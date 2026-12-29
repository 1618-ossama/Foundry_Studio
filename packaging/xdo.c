// Just enough of xdotool, on XTest, to use a native dialog and to close a window.
// xdo type TEXT | key [ctrl+]KEYSYM | click X Y | focus|geometry|parent|close [TITLE]
#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static Display *d;
static char *title_of(Window w) {
  Atom type; int format; unsigned long items, left; unsigned char *name = 0;
  XGetWindowProperty(d, w, XInternAtom(d, "_NET_WM_NAME", False), 0, 256, False, AnyPropertyType, &type, &format, &items, &left, &name);
  return (char *)name;
}
/* The first mapped window that can be closed and, if `title` is given, is called that. */
static Window find(Window w, const char *title) {
  Atom del = XInternAtom(d, "WM_DELETE_WINDOW", False), *list; int n = 0;
  XWindowAttributes a;
  if (XGetWMProtocols(d, w, &list, &n)) {
    XGetWindowAttributes(d, w, &a);
    for (int i = 0; i < n; i++) if (list[i] == del && a.map_state == IsViewable) {
      char *name = title_of(w);
      if (!title || (name && !strcmp(name, title))) return w;
    }
  }
  Window root, parent, *kids; unsigned k = 0;
  XQueryTree(d, w, &root, &parent, &kids, &k);
  for (unsigned i = 0; i < k; i++) { Window f = find(kids[i], title); if (f) return f; }
  return 0;
}
static void press(KeySym sym, int down) { XTestFakeKeyEvent(d, XKeysymToKeycode(d, sym), down, 0); XFlush(d); usleep(5000); }
/* Characters the layout lacks are bound to a spare key for the time it takes to type them. */
static void type(const char *s) {
  int lo, hi, per; XDisplayKeycodes(d, &lo, &hi);
  int spare = hi;
  for (const unsigned char *p = (const unsigned char *)s; *p;) {
    int len = *p < 0x80 ? 1 : *p < 0xe0 ? 2 : *p < 0xf0 ? 3 : 4;
    long c = len == 1 ? *p : *p & (0x7f >> len);
    for (int i = 1; i < len; i++) c = c << 6 | (p[i] & 0x3f);
    p += len;
    KeySym sym = c < 0x100 ? (KeySym)c : 0x01000000 | c, both[2] = {sym, sym};
    XChangeKeyboardMapping(d, spare, 2, both, 1); XSync(d, False); usleep(20000);
    XTestFakeKeyEvent(d, spare, True, 0); XTestFakeKeyEvent(d, spare, False, 0); XSync(d, False); usleep(20000);
  }
}
int main(int argc, char **argv) {
  if (!(d = XOpenDisplay(0)) || argc < 2) return 2;
  const char *cmd = argv[1], *arg = argc > 2 ? argv[2] : 0;
  if (!strcmp(cmd, "type")) type(arg);
  else if (!strcmp(cmd, "key")) {
    KeySym with = !strncmp(arg, "ctrl+", 5) ? XK_Control_L : !strncmp(arg, "alt+", 4) ? XK_Alt_L : 0;
    KeySym sym = XStringToKeysym(with ? strchr(arg, '+') + 1 : arg);
    if (with) press(with, True);
    press(sym, True); press(sym, False);
    if (with) press(with, False);
  } else if (!strcmp(cmd, "click")) {
    XTestFakeMotionEvent(d, 0, atoi(argv[2]), atoi(argv[3]), 0);
    XTestFakeButtonEvent(d, 1, True, 0); XTestFakeButtonEvent(d, 1, False, 0);
  } else {
    Window w = find(DefaultRootWindow(d), arg);
    if (!w) return 1;
    if (!strcmp(cmd, "focus")) { XRaiseWindow(d, w); XSetInputFocus(d, w, RevertToPointerRoot, CurrentTime); }
    else if (!strcmp(cmd, "parent")) {
      Window parent;
      if (!XGetTransientForHint(d, w, &parent) || !title_of(parent)) return 1;
      puts(title_of(parent));
    } else if (!strcmp(cmd, "close")) {
      XEvent e = {0};
      e.xclient.type = ClientMessage; e.xclient.window = w; e.xclient.format = 32;
      e.xclient.message_type = XInternAtom(d, "WM_PROTOCOLS", False);
      e.xclient.data.l[0] = XInternAtom(d, "WM_DELETE_WINDOW", False);
      XSendEvent(d, w, False, NoEventMask, &e);
    } else if (!strcmp(cmd, "geometry")) {
      XWindowAttributes a; Window child; int x, y;
      XGetWindowAttributes(d, w, &a);
      XTranslateCoordinates(d, w, DefaultRootWindow(d), 0, 0, &x, &y, &child);
      printf("%d %d %d %d\n", x, y, a.width, a.height);
    }
  }
  XSync(d, False);
  return 0;
}
