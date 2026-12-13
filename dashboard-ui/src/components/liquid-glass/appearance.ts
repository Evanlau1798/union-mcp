import { createContext, useContext } from 'react';

// Recreate the renderer's colour samples on theme changes without remounting inputs or moving focus.
// Seed clear controls with this tone in the same DOM commit. The kit still
// measures the actual surface and overrides the tone if it differs.
export const GlassAppearance = createContext<'light' | 'dark' | undefined>(undefined);
export function useGlassAppearance() {
  return useContext(GlassAppearance);
}
