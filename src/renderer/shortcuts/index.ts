// Public shortcut API used by the app. Keep this entry React-free so Node
// tests can import the registry, matcher and store without a DOM.

export * from './actions';
export * from './bindings';
export * from './store';
