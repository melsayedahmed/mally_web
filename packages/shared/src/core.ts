/**
 * The minimal entry for code that must run before the rest of the package:
 * money formatting, the currency catalog and interface text. The web app
 * sets the language up with it first, so the labels other modules prepare
 * when they load are already in the chosen language.
 */
export * from './money';
export * from './currency';
export * from './i18n';
