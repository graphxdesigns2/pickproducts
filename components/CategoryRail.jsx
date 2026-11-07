export default function CategoryRail({
  categories = [],
  activeCategory,
  onSelect,
}) {
  if (categories.length === 0) return null;

  return (
    <div className="category-rail">
      {categories.map((c) => (
        <button
          key={c}
          className={`chip${c === activeCategory ? " active" : ""}`}
          onClick={() => onSelect(c)}
        >
          {c}
        </button>
      ))}
    </div>
  );
}
