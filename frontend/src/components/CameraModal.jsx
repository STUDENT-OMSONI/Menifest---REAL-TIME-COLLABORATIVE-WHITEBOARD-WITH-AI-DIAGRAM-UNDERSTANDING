import { useCallback, useEffect, useRef, useState } from 'react'
import { importDiagramImage } from '../lib/diagramImport.js'

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result || '')
      const img = new Image()
      img.onload = () => {
        const maxSide = 2048
        if (Math.max(img.naturalWidth, img.naturalHeight) <= maxSide && dataUrl.length < 4_500_000) {
          resolve(dataUrl)
          return
        }
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
        const c = document.createElement('canvas')
        c.width = Math.max(1, Math.round(img.naturalWidth * scale))
        c.height = Math.max(1, Math.round(img.naturalHeight * scale))
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
        resolve(c.toDataURL('image/jpeg', 0.92))
      }
      img.onerror = () => resolve(dataUrl)
      img.src = dataUrl
    }
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.readAsDataURL(file)
  })
}

export default function CameraModal({ initialMode = 'camera', hasShapes = false, onClose, onImported }) {
  const [tab, setTab] = useState(initialMode)
  const [facing, setFacing] = useState('environment')
  const [preview, setPreview] = useState('')
  const [camError, setCamError] = useState('')
  const [camReady, setCamReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState('')
  const [err, setErr] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [autoGenerate, setAutoGenerate] = useState(true)
  const [replaceBoard, setReplaceBoard] = useState(true)

  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const fileRef = useRef(null)

  const stopStream = useCallback(() => {
    const st = streamRef.current
    if (st) {
      for (const t of st.getTracks()) t.stop()
      streamRef.current = null
    }
    if (videoRef.current) videoRef.current.srcObject = null
    setCamReady(false)
  }, [])

  useEffect(() => {
    if (tab !== 'camera' || preview) {
      stopStream()
      return undefined
    }
    let cancelled = false
    setCamError('')
    setCamReady(false)

    if (!navigator.mediaDevices?.getUserMedia) {
      setCamError('Camera capture is not available in this browser. Use Upload image instead.')
      return undefined
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then((stream) => {
        if (cancelled) {
          for (const t of stream.getTracks()) t.stop()
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          videoRef.current.onloadedmetadata = () => {
            if (!cancelled) setCamReady(true)
          }
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setCamError(
            e?.name === 'NotAllowedError'
              ? 'Camera permission was blocked. Allow camera access or switch to Upload image.'
              : 'No camera detected or camera is busy. You can upload an image instead.'
          )
        }
      })

    return () => {
      cancelled = true
      stopStream()
    }
  }, [tab, preview, facing, stopStream])

  useEffect(() => () => stopStream(), [stopStream])

  const acceptFile = useCallback(async (file) => {
    if (!file || !file.type.startsWith('image/')) {
      setErr('Please choose an image file (PNG, JPG, or WebP).')
      return
    }
    setErr('')
    try {
      const url = await fileToDataUrl(file)
      setPreview(url)
    } catch (e) {
      setErr(e.message || 'Could not load image.')
    }
  }, [])

  useEffect(() => {
    const onPaste = (e) => {
      const items = e.clipboardData?.items || []
      for (const it of items) {
        if (it.type.startsWith('image/')) {
          const f = it.getAsFile()
          if (f) {
            setTab('upload')
            acceptFile(f)
          }
          break
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [acceptFile])

  const capture = () => {
    const v = videoRef.current
    if (!v || !v.videoWidth || !v.videoHeight) return
    const c = document.createElement('canvas')
    c.width = v.videoWidth
    c.height = v.videoHeight
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
    setErr('')
    setPreview(c.toDataURL('image/jpeg', 0.92))
  }

  const runImport = async () => {
    if (!preview || busy) return
    setBusy(true)
    setErr('')
    try {
      const res = await importDiagramImage(preview, setStep)
      if (!res.shapes.length) {
        setErr('No ER boxes, diamonds, or ellipses were detected. Try good lighting and clear dark strokes on light paper.')
        return
      }
      onImported({
        shapes: res.shapes,
        stats: res.stats,
        replace: !hasShapes || replaceBoard,
        autoGenerate,
      })
    } catch (e) {
      setErr(e.message || 'Could not scan that diagram image.')
    } finally {
      setBusy(false)
      setStep('')
    }
  }

  return (
    <div className="scrim" onMouseDown={() => !busy && onClose()}>
      <div className="dialog dialog-wide cam-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="share-head">
          <div>
            <h2>Scan ER Diagram</h2>
            <p className="dialog-p">Capture from camera or upload an image to extract shapes and generate SQL.</p>
          </div>
          <button type="button" className="icon-btn" disabled={busy} aria-label="Close camera modal" onClick={onClose}>
            <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        <div className="cam-tabs" role="tablist" aria-label="Image source">
          <button type="button" role="tab" aria-selected={tab === 'camera'} className={tab === 'camera' ? 'on' : ''}
            onClick={() => { setTab('camera'); setErr(''); setPreview('') }} disabled={busy}>
            Camera mode
          </button>
          <button type="button" role="tab" aria-selected={tab === 'upload'} className={tab === 'upload' ? 'on' : ''}
            onClick={() => { setTab('upload'); setErr('') }} disabled={busy}>
            Upload image
          </button>
        </div>

        {preview ? (
          <div className="cam-preview-wrap">
            <img src={preview} alt="Captured ER diagram preview" className="cam-preview" />
            <div className="cam-preview-bar">
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setPreview(''); setErr('') }}>
                {tab === 'camera' ? 'Retake photo' : 'Choose another'}
              </button>
              {hasShapes && (
                <label className="cam-check">
                  <input type="checkbox" checked={replaceBoard} disabled={busy} onChange={(e) => setReplaceBoard(e.target.checked)} />
                  <span>Replace existing shapes</span>
                </label>
              )}
              <label className="cam-check">
                <input type="checkbox" checked={autoGenerate} disabled={busy} onChange={(e) => setAutoGenerate(e.target.checked)} />
                <span>Auto-generate SQL</span>
              </label>
            </div>
          </div>
        ) : tab === 'camera' ? (
          <div className="cam-stage">
            {camError ? (
              <div className="cam-fallback">
                <p>{camError}</p>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setTab('upload')}>
                  Switch to Upload image
                </button>
              </div>
            ) : (
              <>
                <video ref={videoRef} autoPlay playsInline muted className="cam-video" />
                <div className="cam-reticle" aria-hidden="true">
                  <span>Frame your ER diagram clearly</span>
                </div>
                <div className="cam-controls">
                  <button type="button" className="btn btn-sm" onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}>
                    Flip camera
                  </button>
                  <button type="button" className="btn btn-primary" disabled={!camReady} onClick={capture}>
                    {camReady ? 'Capture photo' : 'Starting camera…'}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div
            className={`cam-drop${dragOver ? ' over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              acceptFile(e.dataTransfer?.files?.[0])
            }}
          >
            <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <p><b>Drop an ER diagram image here</b> or paste with Ctrl+V</p>
            <span>PNG, JPG, or WebP from paper photos, whiteboards, or screenshots</span>
            <input ref={fileRef} type="file" accept="image/*" className="sr" onChange={(e) => acceptFile(e.target.files?.[0])} />
            <button type="button" className="btn btn-primary btn-sm" onClick={() => fileRef.current?.click()}>
              Choose image file
            </button>
          </div>
        )}

        {err && <p className="cam-err">{err}</p>}

        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          {preview && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={runImport}>
              {busy ? (step || 'Scanning…') : (autoGenerate ? 'Scan & Generate SQL' : 'Import to board')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
