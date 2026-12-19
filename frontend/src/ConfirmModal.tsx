import './ConfirmModal.css';

export default function ConfirmModal({open, title, message, confirmLabel = '확인', danger, busy, alert, onConfirm, onCancel}: {
    open: boolean,
    title: string,
    message: string,
    confirmLabel?: string,
    danger?: boolean,
    busy?: boolean,
    alert?: boolean,
    onConfirm: () => void,
    onCancel: () => void,
}) {
    if (!open) return null;
    return (
        <div className="confirm-back" role="presentation" onClick={() => { if (!busy) onCancel(); }}>
            <div className="confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title"
                 onClick={(e) => e.stopPropagation()}>
                <h2 id="confirm-title">{title}</h2>
                <p>{message}</p>
                <footer>
                    {!alert && <button type="button" className="act" disabled={busy} onClick={onCancel}>취소</button>}
                    <button type="button" className={danger ? 'act danger' : 'primary'} disabled={busy}
                            onClick={onConfirm} autoFocus>
                        {busy ? '처리 중' : confirmLabel}
                    </button>
                </footer>
            </div>
        </div>
    );
}
