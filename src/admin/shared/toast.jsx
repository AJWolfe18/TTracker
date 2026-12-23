import React, { useState, useCallback } from 'react';

// Toast notification context and component
const ToastContext = React.createContext();

export function ToastProvider({ children }) {
    const [toasts, setToasts] = useState([]);

    const addToast = useCallback((message, type = 'info', duration = 5000) => {
        const id = Date.now();
        setToasts(prev => [...prev, { id, message, type }]);
        if (duration > 0) {
            setTimeout(() => {
                setToasts(prev => prev.filter(t => t.id !== id));
            }, duration);
        }
        return id;
    }, []);

    const removeToast = useCallback((id) => {
        setToasts(prev => prev.filter(t => t.id !== id));
    }, []);

    return React.createElement(ToastContext.Provider, { value: { addToast, removeToast } },
        children,
        React.createElement('div', { className: 'toast-container' },
            toasts.map(toast =>
                React.createElement('div', { key: toast.id, className: `toast toast-${toast.type}` },
                    React.createElement('span', { className: 'toast-message' }, toast.message),
                    React.createElement('button', {
                        className: 'toast-close',
                        onClick: () => removeToast(toast.id)
                    }, '×')
                )
            )
        )
    );
}

export function useToast() {
    return React.useContext(ToastContext);
}

// Undo Toast Component - special toast with 10-second countdown and Undo button
export function UndoToast({ entityType, entityId, fieldName, oldValue, onUndo, onDismiss }) {
    const [timeLeft, setTimeLeft] = React.useState(10);
    const [undoing, setUndoing] = React.useState(false);

    React.useEffect(() => {
        const timer = setInterval(() => {
            setTimeLeft(t => {
                if (t <= 1) {
                    onDismiss();
                    return 0;
                }
                return t - 1;
            });
        }, 1000);

        return () => clearInterval(timer);
    }, [onDismiss]);

    const handleUndo = async () => {
        setUndoing(true);
        try {
            await onUndo();
            onDismiss();
        } catch {
            setUndoing(false);
        }
    };

    return React.createElement('div', { className: 'undo-toast' },
        React.createElement('span', { className: 'undo-toast-message' },
            `Updated ${fieldName.replace(/_/g, ' ')}`
        ),
        React.createElement('button', {
            className: 'undo-toast-btn',
            onClick: handleUndo,
            disabled: undoing
        },
            undoing ? 'Undoing...' : 'Undo',
            React.createElement('span', { className: 'undo-countdown' }, `(${timeLeft}s)`)
        ),
        React.createElement('button', {
            className: 'toast-close',
            onClick: onDismiss
        }, '×')
    );
}
