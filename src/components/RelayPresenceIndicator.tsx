import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  Popover,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import SyncIcon from "@mui/icons-material/Sync";
import CloudOutlinedIcon from "@mui/icons-material/CloudOutlined";
import type { Event } from "nostr-tools";
import {
  checkRelayPresence,
  clearRelayPresence,
  relayHost,
} from "../nostr/relayPresence";
import { publishEvent } from "../nostr/publish";
import { blobStorageOf, checkServerHolds, formatBytes, type BlobStorage } from "../lib/blobStorage";

const GREEN = "#34D399";
const AMBER = "#F59E0B";

/**
 * Relay coverage for a page: shows how many of the user's relays hold it and,
 * on click, which ones. When none do, it shows a warning and offers a
 * re-broadcast. Only meaningful for signed pages — the caller skips device-only
 * (unsigned) documents.
 *
 * Pages too big for a relay event keep their content on a Blossom server and
 * only a pointer on relays. Those get a cloud mark beside the dots and a
 * Storage section in the popover; the parts are checked when it opens.
 */
export default function RelayPresenceIndicator({
  event,
  relays,
  content,
  disabled = false,
}: {
  event: Event | null;
  relays: string[];
  /** The event's decrypted content, to show where a big page's content lives. */
  content?: string | null;
  disabled?: boolean;
}) {
  const storage = useMemo(() => blobStorageOf(content), [content]);
  // server origin -> true (holds every part) / false (missing or unreachable)
  const [held, setHeld] = useState<Record<string, boolean>>({});
  const [checkingStorage, setCheckingStorage] = useState(false);
  const storageMissing = Object.values(held).some((ok) => !ok);
  useEffect(() => setHeld({}), [storage]);
  const [present, setPresent] = useState<string[] | null>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [rebroadcasting, setRebroadcasting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!event || disabled) {
      setPresent(null);
      return;
    }
    setPresent(null);
    checkRelayPresence(event, relays)
      .then((result) => {
        if (!cancelled) setPresent(result);
      })
      .catch(() => {
        if (!cancelled) setPresent([]);
      });
    return () => {
      cancelled = true;
    };
  }, [event, relays, disabled]);

  const checking = present === null;
  const missing = !checking && present.length === 0;
  const label = checking
    ? "Checking relays…"
    : missing
    ? "Not on any relay"
    : `On ${present.length} of ${relays.length} relay${relays.length === 1 ? "" : "s"}`;
  const storageLabel = storage
    ? storageMissing
      ? `Content missing on ${storage.servers.map((s) => s.host).join(", ")}`
      : `Content on ${storage.servers.map((s) => s.host).join(", ")}`
    : null;
  const tooltip = storageLabel ? `${label} · ${storageLabel}` : label;

  const checkStorage = async (st: BlobStorage, force = false) => {
    setCheckingStorage(true);
    const entries = await Promise.all(
      st.servers.map(async (s) => [s.server, await checkServerHolds(s, force)] as const),
    );
    setHeld(Object.fromEntries(entries));
    setCheckingStorage(false);
  };

  const openPopover = (target: HTMLElement) => {
    setAnchorEl(target);
    if (storage) void checkStorage(storage);
  };

  const handleRebroadcast = async () => {
    if (!event || rebroadcasting) return;
    setRebroadcasting(true);
    setError(null);
    try {
      await publishEvent(event, relays);
      clearRelayPresence(event);
      const fresh = await checkRelayPresence(event, relays, { force: true });
      setPresent(fresh);
    } catch (err) {
      console.error("Re-broadcast failed:", err);
      setError("Re-broadcast failed. Check your connection and try again.");
    } finally {
      setRebroadcasting(false);
    }
  };

  return (
    <>
      <Tooltip title={tooltip}>
        <Box
          role="button"
          tabIndex={0}
          aria-label={`Relay status: ${tooltip}`}
          onClick={(e) => {
            e.stopPropagation();
            openPopover(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              openPopover(e.currentTarget);
            }
          }}
          sx={{
            display: "inline-flex",
            alignItems: "center",
            gap: 0.3,
            px: 0.4,
            py: 0.2,
            borderRadius: 1,
            cursor: "pointer",
            "&:hover": { bgcolor: (t) => alpha(t.palette.text.primary, 0.06) },
          }}
        >
          {storage && (
            <CloudOutlinedIcon
              sx={{ fontSize: 14, mr: 0.35, color: storageMissing ? AMBER : "text.secondary" }}
            />
          )}
          {checking ? (
            <Box sx={{ display: "inline-flex", gap: 0.3 }}>
              <Box sx={{ width: 5, height: 5, borderRadius: "50%", bgcolor: "text.disabled", opacity: 0.5 }} />
              <Box sx={{ width: 5, height: 5, borderRadius: "50%", bgcolor: "text.disabled", opacity: 0.5 }} />
            </Box>
          ) : missing ? (
            <WarningAmberIcon sx={{ fontSize: 15, color: AMBER }} />
          ) : (
            <Box sx={{ display: "inline-flex", gap: 0.3 }}>
              {Array.from({ length: Math.min(present.length, 3) }).map((_, i) => (
                <Box key={i} sx={{ width: 5, height: 5, borderRadius: "50%", bgcolor: GREEN }} />
              ))}
            </Box>
          )}
        </Box>
      </Tooltip>

      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        onClick={(e) => e.stopPropagation()}
        anchorOrigin={{ vertical: "top", horizontal: "right" }}
        transformOrigin={{ vertical: "bottom", horizontal: "right" }}
        slotProps={{
          paper: {
            role: "dialog",
            "aria-label": "Relay status",
            sx: {
              mt: -1,
              p: 1.5,
              width: 280,
              borderRadius: 1.5,
              border: "1px solid",
              borderColor: "divider",
              backgroundImage: "none",
            },
          },
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "text.disabled" }}>
            Relays
          </Typography>
          {!checking && (
            <Chip
              label={missing ? "Not synced" : `${present.length}/${relays.length}`}
              size="small"
              sx={{
                height: 18,
                fontSize: "0.62rem",
                fontWeight: 700,
                bgcolor: alpha(missing ? AMBER : GREEN, 0.15),
                color: missing ? AMBER : "#0f9d6b",
              }}
            />
          )}
        </Box>

        {missing && (
          <Alert severity="warning" sx={{ mb: 1, py: 0.25, fontSize: "0.72rem" }}>
            None of your relays have this page.
          </Alert>
        )}

        {checking ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 1.5 }}>
            <CircularProgress size={18} />
          </Box>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25, mb: 1 }}>
            {relays.map((relay) => {
              const has = present.includes(relay);
              return (
                <Box key={relay} sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                  {has ? (
                    <CheckCircleIcon sx={{ fontSize: 14, color: GREEN, flexShrink: 0 }} />
                  ) : (
                    <RadioButtonUncheckedIcon sx={{ fontSize: 14, color: "text.disabled", flexShrink: 0 }} />
                  )}
                  <Typography variant="caption" noWrap sx={{ fontSize: "0.72rem", color: has ? "text.primary" : "text.secondary" }}>
                    {relayHost(relay)}
                  </Typography>
                </Box>
              );
            })}
          </Box>
        )}

        {storage && (
          <>
            <Divider sx={{ mb: 1 }} />
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
              <Typography variant="caption" sx={{ fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "text.disabled" }}>
                Storage
              </Typography>
              <Chip
                label="Blossom"
                size="small"
                sx={{
                  height: 18,
                  fontSize: "0.62rem",
                  fontWeight: 700,
                  bgcolor: alpha(storageMissing ? AMBER : GREEN, 0.15),
                  color: storageMissing ? AMBER : "#0f9d6b",
                }}
              />
            </Box>
            {storageMissing && (
              <Alert severity="warning" sx={{ mb: 1, py: 0.25, fontSize: "0.72rem" }}>
                Some of this page's content couldn't be found. It may not open until the server is back.
              </Alert>
            )}
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25, mb: 1 }}>
              {storage.servers.map((s) => {
                const ok = held[s.server];
                return (
                  <Box key={s.server} sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                    {checkingStorage && ok === undefined ? (
                      <CircularProgress size={12} sx={{ flexShrink: 0, mx: "1px" }} />
                    ) : ok === false ? (
                      <WarningAmberIcon sx={{ fontSize: 14, color: AMBER, flexShrink: 0 }} />
                    ) : (
                      <CheckCircleIcon sx={{ fontSize: 14, color: GREEN, flexShrink: 0 }} />
                    )}
                    <Typography variant="caption" noWrap sx={{ fontSize: "0.72rem", flex: 1, minWidth: 0 }}>
                      {s.host}
                    </Typography>
                    <Typography variant="caption" noWrap sx={{ fontSize: "0.68rem", color: "text.secondary" }}>
                      {s.parts === 1 ? "1 part" : `${s.parts} parts`} · {formatBytes(s.bytes)}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          </>
        )}

        {error && (
          <Alert severity="error" sx={{ mb: 1, py: 0.25, fontSize: "0.72rem" }}>
            {error}
          </Alert>
        )}

        <Divider sx={{ mb: 1 }} />
        <Button
          fullWidth
          size="small"
          variant={missing ? "contained" : "outlined"}
          color={missing ? "warning" : "secondary"}
          disabled={rebroadcasting || !event}
          onClick={handleRebroadcast}
          startIcon={
            rebroadcasting ? <CircularProgress size={14} color="inherit" /> : <SyncIcon sx={{ fontSize: 16 }} />
          }
          sx={{ textTransform: "none", fontWeight: 700, fontSize: "0.78rem" }}
        >
          {rebroadcasting ? "Re-broadcasting…" : "Re-broadcast to relays"}
        </Button>
      </Popover>
    </>
  );
}
