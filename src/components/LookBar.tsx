export type LookInfo = { id: string; name: string; subtitle?: string; colors: string[] };

type Props = {
  looks: LookInfo[];
  active: string;
  onSelect: (id: string) => void;
};

/** A ring of chain links in the look's colours. */
function Swatch({ colors }: { colors: string[] }) {
  const n = 8;
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        const x = 24 + Math.cos(a) * 14;
        const y = 24 + Math.sin(a) * 14;
        const deg = (a * 180) / Math.PI + 90;
        return (
          <ellipse
            key={i}
            cx={x}
            cy={y}
            rx="3.2"
            ry="6"
            transform={`rotate(${deg} ${x} ${y})`}
            fill="none"
            stroke={colors[i % colors.length]}
            strokeWidth="3"
          />
        );
      })}
    </svg>
  );
}

export function LookBar({ looks, active, onSelect }: Props) {
  return (
    <div className="filter-bar" role="radiogroup" aria-label="Chains">
      <button
        type="button"
        role="radio"
        aria-checked={active === ''}
        className={`filter-btn${active === '' ? ' active' : ''}`}
        onClick={() => onSelect('')}
        title="No chain"
      >
        <span className="filter-icon">
          <svg viewBox="0 0 48 48" aria-hidden="true">
            <circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" strokeWidth="4" />
            <path d="M13 35 35 13" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
          </svg>
        </span>
        <span className="filter-label">None</span>
      </button>
      {looks.map((l) => (
        <button
          key={l.id}
          type="button"
          role="radio"
          aria-checked={active === l.id}
          className={`filter-btn look${active === l.id ? ' active' : ''}`}
          onClick={() => onSelect(l.id)}
          title={l.subtitle ? `${l.name}: ${l.subtitle}` : l.name}
        >
          <span className="filter-icon">
            <Swatch colors={l.colors} />
          </span>
          <span className="filter-label">{l.name}</span>
        </button>
      ))}
    </div>
  );
}
