import { createContext, useContext } from 'react';

// Recreate the renderer's colour samples on theme changes without remounting inputs or moving focus.
export const GlassAppearance = createContext<'light' | 'dark' | undefined>(undefined);
export function useGlassAppearance() {
  return useContext(GlassAppearance);
}
