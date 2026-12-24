'use client';

import { type ComponentProps, useLayoutEffect, useRef } from 'react';

/** Long enough for 9,999억; an account number pasted by mistake is cut off. */
const MAX_DIGITS = 12;

const digitsOf = (text: string) => {
  const d = text.replace(/\D/g, '').slice(0, MAX_DIGITS);
  return d ? String(Number(d)) : '';
};

/**
 * An amount in won: digits only, grouped as it is typed. `onValue` gets the
 * bare digits ('' when empty), so an emptied field stays empty.
 */
export default function WonInput({
  value,
  onValue,
  ...rest
}: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type' | 'inputMode'> & {
  /** Digits, or a number (0 shows as empty). */
  value: string | number;
  onValue: (digits: string) => void;
}) {
  const own = useRef<HTMLInputElement>(null);
  // Digits right of the caret, so the grouping commas never move it.
  const right = useRef<number | null>(null);
  const digits =
    typeof value === 'number'
      ? digitsOf(value ? String(Math.round(value)) : '')
      : digitsOf(value.split('.')[0]);
  const text = digits ? Number(digits).toLocaleString('ko-KR') : '';

  useLayoutEffect(() => {
    let left = right.current;
    right.current = null;
    if (left === null || !own.current) return;
    let at = text.length;
    while (at > 0 && left > 0) {
      at -= 1;
      if (text[at] !== ',') left -= 1;
    }
    if (text[at - 1] === ',') at -= 1;
    own.current.setSelectionRange(at, at);
  });

  return (
    <input
      ref={own}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      {...rest}
      value={text}
      onChange={(e) => {
        const typed = e.target.value;
        const caret = e.target.selectionStart ?? typed.length;
        right.current = typed.slice(caret).replace(/\D/g, '').length;
        onValue(digitsOf(typed));
      }}
    />
  );
}
