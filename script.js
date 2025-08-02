const { useState, useEffect, useSyncExternalStore, useCallback, useRef } = React;

const room = new WebsimSocket();

// --- Collections ---
const chatMessagesCollection = room.collection('chat_messages_v1');
const tipperStatusCollection = room.collection('tipper_status_v1'); // { username, isTipper: true }
const badgePreferenceCollection = room.collection('badge_preferences_v2'); // { userId, showBadge, username }
const badgeGiftsCollection = room.collection('badge_gifts_v1'); // { gifterUsername, giftedUsername, sourceCommentId }

function useOnlineUsers() {
    const [users, setUsers] = useState([]);

    useEffect(() => {
        const handlePresenceChange = () => {
            // room.peers is a read-only proxy that is always up-to-date.
            setUsers(Object.values(room.peers || {}));
        };
        
        // The room might not be initialized yet, so we'll wait for presence events
        const unsubscribe = room.subscribePresence(handlePresenceChange);
        
        // Set initial state in case we are already connected
        handlePresenceChange();
        
        return () => unsubscribe();
    }, []);

    return users;
}

function App() {
    const [currentUser, setCurrentUser] = useState(null);
    const [project, setProject] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [totalTips, setTotalTips] = useState(0);
    const [topGifter, setTopGifter] = useState({ username: 'None', count: 0 });

    const onlineUsers = useOnlineUsers();

    const tippers = useSyncExternalStore(
        tipperStatusCollection.subscribe,
        tipperStatusCollection.getList
    ) || [];

    const gifts = useSyncExternalStore(
        badgeGiftsCollection.subscribe,
        badgeGiftsCollection.getList
    ) || [];

    useEffect(() => {
        if (gifts.length === 0) {
            setTopGifter({ username: 'None', count: 0 });
            return;
        }
        const counts = gifts.reduce((acc, gift) => {
            if (!gift.gifterUsername) return acc;
            acc[gift.gifterUsername] = (acc[gift.gifterUsername] || 0) + 1;
            return acc;
        }, {});

        if (Object.keys(counts).length === 0) {
            setTopGifter({ username: 'None', count: 0 });
            return;
        }

        const [topUsername, topCount] = Object.entries(counts).sort(([, a], [, b]) => b - a)[0];
        setTopGifter({ username: topUsername, count: topCount });
    }, [gifts]);

    const isCurrentUserTipper = currentUser && tippers.some(t => t.username === currentUser.username);

    const fetchInitialData = async () => {
        try {
            await room.initialize();
            const user = await window.websim.getCurrentUser();
            setCurrentUser(user);
            const proj = await window.websim.getCurrentProject();
            setProject(proj);
        } catch (e) {
            console.error("Initialization failed:", e);
        } finally {
            setIsLoading(false);
        }
    };
    
    const processTipComments = useCallback(async () => {
        if (!project) return;
        console.log("Processing tip comments...");
        
        try {
            const allTipComments = [];
            let cursor = null;
            let hasNextPage = true;

            while(hasNextPage) {
                const url = `/api/v1/projects/${project.id}/comments?only_tips=true${cursor ? `&after=${cursor}` : ''}`;
                const res = await fetch(url);
                const { comments } = await res.json();
                
                if (comments && comments.data) {
                    allTipComments.push(...comments.data);
                    hasNextPage = comments.meta.has_next_page;
                    cursor = comments.meta.end_cursor;
                } else {
                    hasNextPage = false;
                }
            }
            
            setTotalTips(allTipComments.length);

            const existingTippers = new Set(tipperStatusCollection.getList().map(t => t.username));
            const existingGifts = new Set(badgeGiftsCollection.getList().map(g => `${g.sourceCommentId}-${g.giftedUsername}`));

            const newTippers = new Set();
            const mentionRegex = /@(\w+)/g;

            for (const { comment } of allTipComments) {
                 if (comment.author && comment.author.username) {
                    newTippers.add(comment.author.username);
                }
                if (comment.raw_content) {
                    const matches = comment.raw_content.matchAll(mentionRegex);
                    for (const match of matches) {
                        const mentionedUsername = match[1];
                        newTippers.add(mentionedUsername);
                        
                        const giftId = `${comment.id}-${mentionedUsername}`;
                        if (!existingGifts.has(giftId)) {
                             console.log(`${comment.author.username} gifted a badge to ${mentionedUsername}`);
                             await badgeGiftsCollection.create({ 
                                 gifterUsername: comment.author.username, 
                                 giftedUsername: mentionedUsername,
                                 sourceCommentId: comment.id
                            });
                            existingGifts.add(giftId);
                        }
                    }
                }
            }

            for (const tipperUsername of newTippers) {
                if (!existingTippers.has(tipperUsername)) {
                    console.log(`Verifying new tipper: ${tipperUsername}`);
                    await tipperStatusCollection.create({ username: tipperUsername, isTipper: true });
                    existingTippers.add(tipperUsername);
                }
            }
        } catch (error) {
            console.error("Error processing tip comments:", error);
        }
    }, [project]);

    useEffect(() => {
        fetchInitialData();
    }, []);

    const processTipsRef = useRef(processTipComments);
    useEffect(() => {
        processTipsRef.current = processTipComments;
    }, [processTipComments]);

    useEffect(() => {
        if (project) {
            processTipsRef.current();
        }
        
        const handleNewComment = (event) => {
            const { card_data } = event.comment;
            if (card_data && card_data.type === 'tip_comment') {
                console.log("New tip comment detected, re-processing all tips...");
                setTotalTips(prev => prev + 1);
                processTipsRef.current();
            }
        };

        window.websim.addEventListener('comment:created', handleNewComment);

        return () => {
             // Can't remove listener, so this is a no-op.
        };
    }, [project]);

    if (isLoading || !currentUser) {
        return <div>Loading Chat...</div>;
    }

    return (
        <div className="chat-app">
            <Header 
                currentUser={currentUser} 
                isTipper={isCurrentUserTipper}
                totalTips={totalTips}
                topGifter={topGifter}
            />
            <div className="main-content">
                <div className="chat-area">
                    <ChatRoom tippers={tippers} />
                    <MessageForm />
                </div>
                <OnlineUsersList users={onlineUsers} />
            </div>
        </div>
    );
}

function Header({ currentUser, isTipper, totalTips, topGifter }) {
    return (
        <header className="header">
            <div className="header-left">
                <h1>Tipper Chat</h1>
                <div className="header-stats">
                    <div className="stat-item">Total Tips: <span>{totalTips}</span></div>
                    <div className="stat-item">Top Gifter: <span>{topGifter.username} ({topGifter.count})</span></div>
                </div>
            </div>
            <TipperBadgeToggle isTipper={isTipper} currentUser={currentUser} />
        </header>
    );
}

function OnlineUsersList({ users }) {
    return (
        <div className="online-users-list">
            <h2>Online ({users.length})</h2>
            <ul>
                {users.map(user => (
                    <li key={user.id}>
                        <img src={user.avatarUrl} alt={user.username} className="avatar small-avatar" />
                        <span>{user.username}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

function TipperBadgeToggle({ isTipper, currentUser }) {
    const userPreferenceRecord = useSyncExternalStore(
        badgePreferenceCollection.filter({ userId: currentUser.id }).subscribe,
        badgePreferenceCollection.filter({ userId: currentUser.id }).getList
    )?.[0];

    // Default to true if the user is a tipper and has no preference set yet.
    // Otherwise use their saved preference.
    const showBadge = userPreferenceRecord ? userPreferenceRecord.showBadge : isTipper;

    const handleToggle = async (e) => {
        const newShowBadge = e.target.checked;
        if (userPreferenceRecord) {
            await badgePreferenceCollection.update(userPreferenceRecord.id, { showBadge: newShowBadge });
        } else {
            await badgePreferenceCollection.create({ 
                showBadge: newShowBadge, 
                userId: currentUser.id,
                username: currentUser.username,
            });
        }
    };
    
    return (
        <div className="toggle-container">
            <span className="toggle-label">Show TIPPER Badge</span>
            <label className="switch">
                <input 
                    type="checkbox"
                    checked={showBadge} 
                    onChange={handleToggle}
                    disabled={!isTipper}
                />
                <span className="slider"></span>
            </label>
        </div>
    );
}

function ChatRoom({ tippers }) {
    const messages = useSyncExternalStore(
        chatMessagesCollection.subscribe,
        chatMessagesCollection.getList
    ) || [];
    
    const userPreferences = useSyncExternalStore(
        badgePreferenceCollection.subscribe,
        badgePreferenceCollection.getList
    ) || [];
        
    const messagesEndRef = useRef(null);

    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    };

    useEffect(() => {
        scrollToBottom();
    }, [messages]);

    const tipperUsernames = new Set(tippers.map(t => t.username));
    
    const usersWhoShowBadge = new Set(
        userPreferences
            .filter(p => p.showBadge)
            .map(p => p.username)
    );

    // Tippers who have not set a preference should default to showing the badge.
    const tippersWithNoPreference = new Set(
        tippers
            .filter(t => !userPreferences.some(p => p.username === t.username))
            .map(t => t.username)
    );
    
    return (
        <div className="messages-container">
            <div className="message-list">
                {messages.slice().reverse().map(msg => {
                    const isTipper = tipperUsernames.has(msg.username);
                    const shouldShowBadge = usersWhoShowBadge.has(msg.username) || tippersWithNoPreference.has(msg.username);
                    return (
                        <Message 
                            key={msg.id}
                            message={msg} 
                            isTipper={isTipper}
                            showBadge={shouldShowBadge}
                        />
                    );
                })}
                <div ref={messagesEndRef} />
            </div>
        </div>
    );
}

function Message({ message, isTipper, showBadge }) {
    const avatarUrl = `https://images.websim.com/avatar/${message.username}`;
    
    return (
        <div className="message">
            <img src={avatarUrl} alt={message.username} className="avatar" />
            <div className="message-content">
                <div className="message-header">
                    <span className="username">{message.username}</span>
                    {isTipper && showBadge && <span className="tipper-badge">TIPPER</span>}
                </div>
                <div className="message-text">{message.text}</div>
            </div>
        </div>
    );
}


function MessageForm() {
    const [text, setText] = useState('');

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (text.trim() === '') return;

        try {
            await chatMessagesCollection.create({ text: text.trim() });
            setText('');
        } catch (error) {
            console.error("Failed to send message:", error);
        }
    };

    return (
        <form className="message-form" onSubmit={handleSubmit}>
            <input
                type="text"
                className="message-input"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Type a message..."
            />
            <button type="submit" className="send-button">Send</button>
        </form>
    );
}

ReactDOM.render(<App />, document.getElementById('root'));