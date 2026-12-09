const I = (d, extra) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}{extra}
  </svg>
)

const TOOLS = [
  [
    { id: 'select', key: 'V', name: 'Select', icon: I(<path d="M6 4l11 6.5-5 1.5-2.2 5z" />) },
    { id: 'hand', key: 'H', name: 'Pan', icon: I(<path d="M8 12V6.5a1.5 1.5 0 013 0V11m0-5.5a1.5 1.5 0 013 0V11m0-3.5a1.5 1.5 0 013 0V14a6 6 0 01-6 6h-.5a5 5 0 01-4-2L5 14.5a1.5 1.5 0 012.2-2L8 13" />) },
  ],
  [
    { id: 'rect', key: 'R', name: 'Rectangle: entity or step', icon: I(<rect x="4" y="6.5" width="16" height="11" rx="1.5" />) },
    { id: 'diamond', key: 'D', name: 'Diamond: relationship or decision', icon: I(<path d="M12 4l8 8-8 8-8-8z" />) },
    { id: 'ellipse', key: 'O', name: 'Ellipse: attribute', icon: I(<ellipse cx="12" cy="12" rx="8.5" ry="5.5" />) },
    { id: 'terminator', key: 'P', name: 'Pill: start or end', icon: I(<rect x="3.5" y="8" width="17" height="8" rx="4" />) },
  ],
  [
    { id: 'line', key: 'L', name: 'Line: ER connector', icon: I(<path d="M5 19L19 5" />) },
    { id: 'arrow', key: 'A', name: 'Arrow: flow', icon: I(<path d="M5 19L19 5M10 5h9v9" />) },
  ],
  [
    { id: 'pen', key: 'W', name: 'Pen: sketch freehand', icon: I(<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 013 3L8 19z M14.5 6.5l3 3" />) },
    { id: 'text', key: 'T', name: 'Text note', icon: I(<path d="M6 7V5h12v2M12 5v14M9.5 19h5" />) },
  ],
  [
    { id: 'eraser', key: 'X', name: 'Eraser', icon: I(<path d="M8 19h11M5.6 13.4l7.8-7.8a2 2 0 012.8 0l2.2 2.2a2 2 0 010 2.8L11.5 18.6H8.7z" />) },
  ],
]

export default function Toolbar({ tool, setTool, readOnly = false }) {
  const groups = readOnly ? TOOLS.slice(0, 1) : TOOLS
  return (
    <nav className="rail" aria-label="Drawing tools">
      {groups.map((group, gi) => (
        <div className="rail-group" key={gi}>
          {group.map((t) => (
            <button key={t.id} className={`tool${tool === t.id ? ' on' : ''}`} onClick={() => setTool(t.id)}
              aria-label={`${t.name} (${t.key})`} aria-pressed={tool === t.id} data-tip={`${t.name}  ${t.key}`}>
              {t.icon}
            </button>
          ))}
        </div>
      ))}
    </nav>
  )
}
