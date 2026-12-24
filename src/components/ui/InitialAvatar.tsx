/** A person's or a shop's first letter on its colour. */
export default function InitialAvatar({
  name,
  color,
  size = 40,
  faded = false,
}: {
  name: string;
  color: string;
  size?: number;
  faded?: boolean;
}) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{
        width: size,
        height: size,
        background: color,
        fontSize: 'var(--text-base)',
        opacity: faded ? 0.5 : 1,
      }}
    >
      {name.slice(0, 1) || '?'}
    </span>
  );
}
