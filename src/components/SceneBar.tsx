export type SceneInfo = { id: string; name: string; sub?: string; img?: string };

type Props = {
  scenes: SceneInfo[];
  active: string;
  onSelect: (id: string) => void;
};

/** Background scenes: replace the room behind people. '' = the real room. */
export function SceneBar({ scenes, active, onSelect }: Props) {
  return (
    <div className="filter-bar" role="radiogroup" aria-label="Background scenes">
      {scenes.map((s) => (
        <button
          key={s.id || 'none'}
          type="button"
          role="radio"
          aria-checked={active === s.id}
          className={`filter-btn scene${active === s.id ? ' active' : ''}`}
          onClick={() => onSelect(s.id)}
          title={s.sub ? `${s.name}: ${s.sub}` : s.name}
        >
          <span className="filter-icon scene-thumb">{s.img ? <img src={s.img} alt="" /> : null}</span>
          <span className="filter-label">{s.id ? s.name : 'Real room'}</span>
        </button>
      ))}
    </div>
  );
}
