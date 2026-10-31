/**
 * The minimal entry for code that must run before the rest of the package:
 * money formatting, the currency catalog and interface text. The web app
 * sets the language up with it first, so the labels other modules prepare
 * when they load are already in the chosen language.
 */
export * from './money';
// The catalog only: the rest of ./currency (conversion) reaches the enums, whose labels must wait for the language.
export * from './currency/catalog';
export * from './i18n';
