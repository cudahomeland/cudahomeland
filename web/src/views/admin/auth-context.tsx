'use client';

import { createContext, useContext } from 'react';
import type { AuthUser, Permission } from '@/shared/types';

export const AuthContext = createContext<AuthUser | null>(null);

export function useAuth(): AuthUser {
  const u = useContext(AuthContext);
  if (!u) throw new Error('useAuth phải dùng bên trong khu quản trị đã đăng nhập');
  return u;
}

/** Chỉ dùng để ẨN/HIỆN giao diện. Backend mới là nơi quyết định quyền. */
export function useCan(p: Permission): boolean {
  return useAuth().permissions.includes(p);
}
