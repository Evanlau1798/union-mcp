/// <reference types="vite/client" />

const flag = import.meta.env.VITE_UNION_MCP_ENABLE_WORK;
export const workEnabled = (flag === undefined || flag === '1') &&
  (typeof document === 'undefined' || document.documentElement.dataset.work !== 'off');
export const onboardingPreview = typeof document !== 'undefined' && document.documentElement.dataset.preview === 'onboarding';
export const isolatedPreview = onboardingPreview || (typeof document !== 'undefined' && document.documentElement.dataset.preview === 'work');

export const canManageChannels = !isolatedPreview || onboardingPreview;
