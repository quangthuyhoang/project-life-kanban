// Runs before every spec. jsdom has no layout and only logs "not implemented" for scrollTo, which
// the router calls on each navigation.
window.scrollTo = () => undefined
