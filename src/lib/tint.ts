/**
 * A wash of `color` for the circle behind its icon. Takes a hex or a var():
 * gluing an alpha onto the string (`${color}1f`) silently gave no background
 * at all when the colour was a token.
 */
export const tint = (color: string, percent = 12): string =>
  `color-mix(in srgb, ${color} ${percent}%, transparent)`;
