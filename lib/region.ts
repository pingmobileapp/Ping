import { NativeModules, Platform, Settings } from 'react-native';

/** The phone's own region ("US", "GB"), from its settings rather than its language. Empty if unknown. */
function readRegion(): string {
  try {
    const id: unknown = Platform.OS === 'ios' ? Settings.get('AppleLocale') : (NativeModules.I18nManager?.getConstants?.().localeIdentifier ?? NativeModules.I18nManager?.localeIdentifier);
    const text = typeof id === 'string' && id ? id : Intl.DateTimeFormat().resolvedOptions().locale;
    const own = text.match(/rg=([a-z]{2})/i);
    return (own?.[1] ?? text.split('@')[0].match(/[-_]([A-Z]{2})(?![A-Za-z])/)?.[1] ?? '').toUpperCase();
  } catch {
    return '';
  }
}
export const REGION = readRegion();
const FAHRENHEIT = ['', 'US', 'PR', 'GU', 'VI', 'AS', 'MP', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH', 'LR'];
/** Fahrenheit in the US and the few places that share it; Celsius everywhere else. */
export const usesF = FAHRENHEIT.includes(REGION);
/** A temperature stored in °F, as a number in the unit used here. */
export const degrees = (f: number) => Math.round(usesF ? f : ((f - 32) * 5) / 9);
export const temp = (f: number) => `${degrees(f)}°${usesF ? 'F' : 'C'}`;
