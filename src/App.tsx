import React from "react";
import "./App.css";
import {
  Box,
  Drawer,
  IconButton,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import MenuOpenIcon from "@mui/icons-material/MenuOpen";
import {
  createBrowserRouter,
  createHashRouter,
  RouterProvider,
  Outlet,
  useLocation,
  useNavigate,
} from "react-router-dom";

import DocumentList from "./components/DocumentList";
import { DocumentProvider } from "./contexts/DocumentContext";
import { UserProvider, useUser } from "./contexts/UserContext";
import { ThemeModeProvider } from "./contexts/ThemeModeContext";
import { AppDeskProvider } from "./contexts/AppDeskContext";
import DocPage from "./components/DocPage";
import LocalFilePage from "./components/LocalFilePage";
import { LocalFilesProvider } from "./contexts/LocalFilesContext";
import ArticleView from "./components/ArticleView";
import { SharedPagesProvider } from "./contexts/SharedDocsContext";
import { RelayProvider } from "./contexts/RelayContext";
import { DocMetadataProvider } from "./contexts/DocMetadataContext";
import { PublishedProvider } from "./contexts/PublishedContext";
import { BlossomProvider } from "./contexts/BlossomContext";
import { MyFormsProvider } from "./contexts/MyFormsContext";
import { useTextSuggest } from "./hooks/useTextSuggest";

import AllPagesView from "./components/AllPagesView";

const drawerWidth = 264;

/* ── Route components ───────────────────────────────────── */

function DocPageWrapper() {
  const location = useLocation();
  // Keyed on the path only. The document id lives in the path, so switching
  // pages still remounts cleanly — but a hash-only change (e.g. adopting a
  // share link's `#nkeys` after generating one) must NOT remount. Remounting
  // there tore down the editor and the open Share dialog mid-flow, which is
  // why sharing appeared to close the modal and needed repeated clicks.
  // DocPage's own effect already re-runs when `location.hash` changes.
  return <DocPage key={location.pathname} />;
}

/** Desktop app: a document on this computer. The state changes when a file is saved over the open one. */
function LocalFilePageWrapper() {
  const location = useLocation();
  const opened = (location.state as { opened?: number } | null)?.opened ?? 0;
  return <LocalFilePage key={`${location.pathname}:${opened}`} />;
}

function ArticleViewWrapper() {
  const location = useLocation();
  return <ArticleView key={location.pathname} />;
}

export function HomePage() {
  return <AllPagesView />;
}

export function AboutPage() {
  return <Typography variant="h3">About Page</Typography>;
}

export function NotFoundPage() {
  return <Typography variant="h3">404 - Page Not Found</Typography>;
}

/* ── Router ─────────────────────────────────────────────── */
// createBrowserRouter (a "data router") is required for useBlocker to work.
// AppLayout wraps all routes via <Outlet /> so the shell renders once.
// In Tauri (desktop), use createHashRouter since file:// doesn't support history API.
const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const isCapacitor = typeof window !== "undefined" && "Capacitor" in window;
const createRouter = (isTauri || isCapacitor) ? createHashRouter : createBrowserRouter;
const router = createRouter([
  {
    path: "/",
    element: <AppLayout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: "new", element: <DocPageWrapper /> },
      { path: "doc/new", element: <DocPageWrapper /> },
      { path: "doc/:naddr", element: <DocPageWrapper /> },
      { path: "file/:id", element: <LocalFilePageWrapper /> },
      { path: "article/:naddr", element: <ArticleViewWrapper /> },
      { path: "about", element: <AboutPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);

const goTo = (path: string) => void router.navigate(path);

/* ── Authed (per-account) subtree ───────────────────────── */
// Keyed on the active account's pubkey, so switching accounts tears down and
// rebuilds the entire doc/editor layer — DocumentContext, SharedDocs,
// DocMetadata, the TipTap editor, all component state — from a clean slate.
// That is what stops one account's in-memory notes/editor content from bleeding
// into the next (the previous-account-data-after-switch bug). It sits below
// User/Relay/Blossom/MyForms so the signer, relay pool, and forms list survive
// the switch; only this subtree remounts. "anon" keeps a stable key while
// logged out.
function AuthedApp() {
  const { activeAccount } = useUser();
  return (
    <DocumentProvider key={activeAccount?.pubkey ?? "anon"}>
      <SharedPagesProvider>
        <DocMetadataProvider>
          <PublishedProvider>
            <LocalFilesProvider navigate={goTo}>
              <RouterProvider router={router} />
            </LocalFilesProvider>
          </PublishedProvider>
        </DocMetadataProvider>
      </SharedPagesProvider>
    </DocumentProvider>
  );
}

/* ── App root — providers only, no router JSX ───────────── */
export default function App() {
  // ThemeModeProvider sits above everything (including UserProvider) so the
  // auth modals rendered by UserProvider inherit the app theme too.
  return (
    <ThemeModeProvider>
      <UserProvider>
        <RelayProvider>
          <BlossomProvider>
            <MyFormsProvider>
              <AppDeskProvider>
                <AuthedApp />
              </AppDeskProvider>
            </MyFormsProvider>
          </BlossomProvider>
        </RelayProvider>
      </UserProvider>
    </ThemeModeProvider>
  );
}

/* ── Layout shell ───────────────────────────────────────── */
// Lives inside the router so hooks like useLocation / useBlocker work here
// and in any descendant. The theme itself is provided by ThemeModeProvider at
// the app root; here we just read/set the active theme id for the switcher.
function AppLayout() {
  const isDesktop = useMediaQuery("(min-width:900px)");
  const textSuggest = useTextSuggest();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarHidden, setSidebarHidden] = React.useState(false);

  // Immersive typing: hide the desktop sidebar as soon as the user types in the
  // document surface. The left-edge tab and Cmd/Ctrl+Shift+B bring it back.
  React.useEffect(() => {
    if (!isDesktop) {
      setSidebarHidden(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        setSidebarHidden((hidden) => !hidden);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-pages-editor]")) {
        setSidebarHidden(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDesktop]);

  // Leaving the editor restores the workspace sidebar.
  React.useEffect(() => {
    if (!/^\/(doc|file)\//.test(location.pathname) && location.pathname !== "/new") {
      setSidebarHidden(false);
    }
  }, [location.pathname]);

  // Android hardware/gesture back: navigate within the app instead of closing
  // it. Without a `backButton` listener Capacitor performs its default action
  // (exit). Imported dynamically (like the other Capacitor packages) so the web
  // bundle doesn't pull in @capacitor/core, which would set window.Capacitor and
  // flip native-detection / the router on web.
  React.useEffect(() => {
    const cap = (
      window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }
    ).Capacitor;
    if (!cap?.isNativePlatform?.()) return;

    let remove: (() => void) | undefined;
    let cancelled = false;
    void import("@capacitor/app")
      .then(({ App }) => {
        if (cancelled) return;
        return App.addListener("backButton", () => {
          const idx =
            (window.history.state as { idx?: number } | null)?.idx ?? 0;
          if (location.pathname !== "/") {
            // Go back through history when there is one; otherwise (e.g. a deep
            // link opened straight onto a page) fall back to home.
            if (idx > 0) window.history.back();
            else navigate("/", { replace: true });
          } else {
            App.exitApp();
          }
        }).then((handle) => {
          remove = () => handle.remove();
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      remove?.();
    };
  }, [location.pathname, navigate]);

  const outletContext = React.useMemo(
    () => ({
      textSuggest,
    }),
    [textSuggest],
  );

  return (
    <>
      {/* ===== SIDEBAR + MAIN CONTENT ===== */}
      <Box sx={{ display: "flex", height: "100%", overflow: "hidden" }}>
        {/* DESKTOP DRAWER */}
        {isDesktop && !sidebarHidden && (
          <Drawer
            variant="permanent"
            open
            sx={{
              width: drawerWidth,
              flexShrink: 0,
              "& .MuiDrawer-paper": {
                width: drawerWidth,
                boxSizing: "border-box",
                bgcolor: "background.paper",
                borderRadius: 0,
                display: "flex",
                flexDirection: "column",
                borderRight: "1px solid",
                borderColor: "divider",
                backgroundImage: "none",
              },
            }}
          >
            <Box
              sx={{
                flex: 1,
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
              }}
            >
              <DocumentList onEdit={() => {}} />
            </Box>
          </Drawer>
        )}

        {isDesktop && sidebarHidden && (
          <Tooltip title="Show sidebar (Ctrl/⌘+Shift+B)" placement="right">
            <IconButton
              aria-label="Show sidebar"
              onClick={() => setSidebarHidden(false)}
              sx={{
                position: "fixed",
                top: "50%",
                left: 0,
                transform: "translateY(-50%)",
                zIndex: 1400,
                borderRadius: "0 8px 8px 0",
                border: "1px solid",
                borderLeft: "none",
                borderColor: "divider",
                bgcolor: "background.paper",
                boxShadow: 2,
                px: 0.5,
                py: 1,
                "&:hover": { bgcolor: "background.paper" },
              }}
            >
              <MenuOpenIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}

        {/* MAIN CONTENT */}
        <Box
          component="main"
          sx={{
            flexGrow: 1,
            p: 0,
            height: "100%",
            overflow: "hidden",
            boxSizing: "border-box",
            bgcolor: "background.default",
          }}
        >
          <Outlet context={outletContext} />
        </Box>
      </Box>
    </>
  );
}
