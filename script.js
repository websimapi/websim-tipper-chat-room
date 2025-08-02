const { useState, useEffect, useSyncExternalStore, useCallback, useRef } = React;

const room = new WebsimSocket();

// --- Collections ---
const chatMessagesCollection = room.collection('chat_messages_v1');
const tipperStatusCollection = room.collection('tipper_status_v1'); // { username, isTipper: true }
const badgePreferenceCollection = room.collection('badge_preferences_v1'); // { userId, showBadge }

function App() {
    const [currentUser, setCurrentUser] = useState(null);
    const [project, setProject] = useState(null);
    const [isLoading, setIsLoading] = useState(true);

    const tippers = useSyncExternalStore(
        tipperStatusCollection.subscribe,
        tipperStatusCollection.getList
    ) || [];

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
    
    const verifyTippers = useCallback(async () => {
        if (!project) return;

        try {
            const res = await fetch(`/api/v1/projects/${project.id}/comments?only_tips=true`);
            const { comments } = await res.json();
            
            if (!comments || !comments.data) return;

            const existingTippers = tipperStatusCollection.getList().map(t => t.username);
            const newTippers = new Set();
            
            const mentionRegex = /@(\w+)/g;

            comments.data.forEach(({ comment }) => {
                if (comment.author && comment.author.username) {
                    newTippers.add(comment.author.username);
                }
                if (comment.raw_content) {
                    const matches = comment.raw_content.matchAll(mentionRegex);
                    for (const match of matches) {
                        newTippers.add(match[1]);
                    }
                }
            });

            for (const tipperUsername of newTippers) {
                if (!existingTippers.includes(tipperUsername)) {
                    console.log(`Verifying new tipper: ${tipperUsername}`);
                    await tipperStatusCollection.create({ username: tipperUsername, isTipper: true });
                }
            }
        } catch (error) {
            console.error("Error verifying tippers:", error);
        }
    }, [project]);

    useEffect(() => {
        fetchInitialData();
    }, []);

    const verifyTippersRef = useRef(verifyTippers);
    useEffect(() => {
        verifyTippersRef.current = verifyTippers;
    }, [verifyTippers]);

    useEffect(() => {
        if (project) {
            verifyTippersRef.current();
        }
        
        const handleNewComment = (event) => {
            const { card_data } = event.comment;
            if (card_data && card_data.type === 'tip_comment') {
                console.log("New tip comment detected, re-verifying tippers...");
                verifyTippersRef.current();
            }
        };

        window.websim.addEventListener('comment:created', handleNewComment);

        // There is no window.websim.removeEventListener, so we add the listener once
        // and let it exist for the lifetime of the app. The ref ensures it calls the
        // latest verifyTippers function.
        return () => {};
    }, [project]);

    if (isLoading || !currentUser) {
        return <div>Loading Chat...</div>;
    }

    return (
        <div className="chat-app">
            <Header currentUser={currentUser} isTipper={isCurrentUserTipper} />
            <ChatRoom tippers={tippers} />
            <MessageForm />
        </div>
    );
}

function Header({ currentUser, isTipper }) {
    return (
        <header className="header">
            <h1>Tipper Chat</h1>
            <TipperBadgeToggle isTipper={isTipper} currentUser={currentUser} />
        </header>
    );
}

function TipperBadgeToggle({ isTipper, currentUser }) {
    const userPreferenceRecord = useSyncExternalStore(
        badgePreferenceCollection.filter({ created_by: currentUser.id }).subscribe,
        badgePreferenceCollection.filter({ created_by: currentUser.id }).getList
    )?.[0];

    const showBadge = userPreferenceRecord ? userPreferenceRecord.showBadge : false;

    const handleToggle = async (e) => {
        const newShowBadge = e.target.checked;
        if (userPreferenceRecord) {
            await badgePreferenceCollection.update(userPreferenceRecord.id, { showBadge: newShowBadge });
        } else {
            await badgePreferenceCollection.create({ showBadge: newShowBadge });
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

    const tipperUsernames = tippers.map(t => t.username);
    
    const usersWhoShowBadge = userPreferences
        .filter(p => p.showBadge)
        .map(p => p.username);
    
    return (
        <div className="messages-container">
            <div className="message-list">
                {messages.map(msg => (
                    <Message 
                        key={msg.id}
                        message={msg} 
                        isTipper={tipperUsernames.includes(msg.username)}
                        showBadge={usersWhoShowBadge.includes(msg.username)}
                    />
                ))}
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