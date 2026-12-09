import { useEffect, useRef } from 'react'

export default function Dialog({ title, body, confirm, onConfirm, onCancel }) {
  const ok = useRef(null)
  useEffect(() => {
    ok.current?.focus()
    const k = (e) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onCancel])
  return (
    <div className="scrim" onMouseDown={onCancel}>
      <div className="dialog" role="alertdialog" aria-labelledby="dlg-t" onMouseDown={(e) => e.stopPropagation()}>
        <h2 id="dlg-t">{title}</h2>
        <p>{body}</p>
        <div className="dialog-actions">
          <button className="btn" onClick={onCancel}>Keep board</button>
          <button ref={ok} className="btn btn-danger" onClick={onConfirm}>{confirm}</button>
        </div>
      </div>
    </div>
  )
}
