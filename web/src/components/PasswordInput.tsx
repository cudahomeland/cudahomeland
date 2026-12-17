'use client';

import { useState, type InputHTMLAttributes } from 'react';

/** Ô mật khẩu có nút con mắt để hiện/ẩn chữ đang gõ. */
export default function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false);
  const label = shown ? 'Ẩn mật khẩu' : 'Hiện mật khẩu';
  return (
    <span className="pw-input">
      <input {...props} type={shown ? 'text' : 'password'} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <button type="button" aria-label={label} title={label} aria-pressed={shown} onClick={() => setShown((x) => !x)}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" />
          {!shown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  );
}
