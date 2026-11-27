import rawConfig from '@tampiloka/cafe-core/config/cafe.json';
import { validateConfig, foregroundForColor, readableAccent, type ModuleId, type CafeConfig } from '@tampiloka/cafe-core/src/config/catalog.mjs';
import { resolveDemoConfiguration } from './configuration';

export type { CafeConfig, ModuleId, ThemeId, PaymentMode } from '@tampiloka/cafe-core/src/config/catalog.mjs';
export { MODULES, PRESETS, THEMES } from '@tampiloka/cafe-core/src/config/catalog.mjs';

const resolved = resolveDemoConfiguration(rawConfig, typeof location === 'undefined' ? undefined : location);
export const activeDemo = resolved.activeDemo;
declare global { var __CAFE_DEMO_CONFIG__: CafeConfig | undefined; }
export const cafeConfig = validateConfig(globalThis.__CAFE_DEMO_CONFIG__ || resolved.config);
export const isModuleEnabled = (module: ModuleId) => cafeConfig.modules.includes(module);
export const hasStaffModules = () => (['cashier', 'ordering', 'kitchen', 'dashboard', 'tables', 'marketing'] as ModuleId[]).some(isModuleEnabled);
export const getDefaultStaffModule = () => (['cashier', 'ordering', 'kitchen', 'dashboard', 'tables', 'marketing'] as ModuleId[]).find(isModuleEnabled) ?? null;
export const getBrandCssVariables = (): Record<string, string> => ({
  '--primary': cafeConfig.brand.primaryColor,
  '--primary-ink': readableAccent(cafeConfig.brand.primaryColor),
  '--primary-foreground': foregroundForColor(cafeConfig.brand.primaryColor),
  '--brand-tint': `color-mix(in srgb, ${cafeConfig.brand.primaryColor} 8%, white)`,
});

