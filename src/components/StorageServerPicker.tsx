import { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Radio,
  TextField,
  Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import DeleteIcon from "@mui/icons-material/Delete";
import { useBlossomServers, type CheckState } from "../contexts/BlossomContext";
import { OFFERED_SERVERS, normalizeServer } from "../blossom/servers";

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function CheckChip({ state }: { state: CheckState | undefined }) {
  if (!state) return null;
  if (state === "checking") {
    return (
      <Chip
        size="small"
        variant="outlined"
        icon={<CircularProgress size={10} />}
        label="Checking…"
      />
    );
  }
  const map: Record<string, { label: string; color: "success" | "error" | "warning" | "default" }> = {
    accepts: { label: "Accepts encrypted files", color: "success" },
    refuses: { label: "Refuses encrypted files", color: "error" },
    "needs-plan": { label: "Needs a plan", color: "warning" },
    "needs-account": { label: "Account not accepted", color: "warning" },
    unreachable: { label: "Couldn't reach", color: "error" },
    unknown: { label: "Not a Blossom server?", color: "default" },
  };
  const { label, color } = map[state.status] ?? map.unknown;
  return <Chip size="small" variant="outlined" color={color} label={label} title={state.message} />;
}

type Props = {
  /** The server picked in this dialog (saved by the parent). */
  value: string | null;
  onChange: (url: string) => void;
  /** Show remove buttons on servers from the profile list. */
  allowRemove?: boolean;
};

/**
 * The list of servers to store pages on: Formstr's two suggestions, the user's
 * profile list, and an "add your own" box that checks the server right away
 * for encrypted uploads.
 */
export default function StorageServerPicker({ value, onChange, allowRemove }: Props) {
  const { listedServers, checks, checkServer, addServer, removeServer } = useBlossomServers();
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");

  // Show what is known about custom servers without prompting the signer.
  useEffect(() => {
    for (const url of listedServers) {
      if (OFFERED_SERVERS.some((s) => s.url === url)) continue;
      if (checks[url]) continue;
      void checkServer(url);
    }
    // Only when the list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listedServers]);

  const pick = (url: string) => {
    onChange(url);
    // Checked as the user now that it's being chosen (a paid server tells us
    // here whether this account has a plan).
    const state = checks[url];
    if (state !== "checking" && (!state || state.status !== "accepts")) {
      void checkServer(url, { force: true, asUser: true });
    }
  };

  const add = async () => {
    const clean = normalizeServer(draft);
    if (!clean) {
      setAddError("Enter a server address that starts with https://");
      return;
    }
    setAdding(true);
    setAddError("");
    try {
      const result = await addServer(clean);
      if (result.status === "accepts") {
        setDraft("");
        onChange(clean);
      } else {
        setAddError(result.message);
      }
    } catch (err) {
      setAddError(err instanceof Error ? err.message : "Couldn't add this server.");
    } finally {
      setAdding(false);
    }
  };

  const selectedState = value ? checks[value] : undefined;

  return (
    <Box>
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        {listedServers.map((url) => {
          const offered = OFFERED_SERVERS.find((s) => s.url === url);
          const selected = value === url;
          return (
            <Box
              key={url}
              role="radio"
              aria-checked={selected}
              tabIndex={0}
              onClick={() => pick(url)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pick(url);
                }
              }}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                px: 1,
                py: 0.75,
                borderRadius: 1,
                cursor: "pointer",
                border: "1px solid",
                borderColor: selected ? "primary.main" : "divider",
                bgcolor: selected ? (theme) => `${theme.palette.primary.main}10` : "transparent",
              }}
            >
              <Radio checked={selected} size="small" tabIndex={-1} sx={{ p: 0.5 }} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
                  <Typography variant="body2" sx={{ fontWeight: 600, wordBreak: "break-all" }}>
                    {hostOf(url)}
                  </Typography>
                  {offered && (
                    <Chip
                      size="small"
                      color={offered.tier === "premium" ? "secondary" : "default"}
                      label={offered.tier === "premium" ? "Premium · paid" : "Community · free"}
                    />
                  )}
                  {(!offered || checks[url]) && <CheckChip state={checks[url]} />}
                </Box>
                {offered && (
                  <Typography variant="caption" color="text.secondary">
                    {offered.description}
                  </Typography>
                )}
              </Box>
              {allowRemove && !offered && !selected && (
                <IconButton
                  size="small"
                  title="Remove from my list"
                  aria-label={`Remove ${hostOf(url)}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void removeServer(url);
                  }}
                >
                  <DeleteIcon fontSize="small" />
                </IconButton>
              )}
            </Box>
          );
        })}
      </Box>

      {selectedState && selectedState !== "checking" && selectedState.status !== "accepts" && (
        <Typography variant="body2" color="warning.main" sx={{ mt: 1 }} role="alert">
          {selectedState.message}
        </Typography>
      )}

      <Box sx={{ display: "flex", gap: 1, mt: 2 }}>
        <TextField
          size="small"
          fullWidth
          label="Add your own server"
          placeholder="https://blossom.example.com"
          value={draft}
          disabled={adding}
          onChange={(e) => {
            setDraft(e.target.value);
            setAddError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void add();
            }
          }}
          error={!!addError}
          helperText={addError || "Checked right away for encrypted uploads."}
        />
        <Button
          variant="outlined"
          startIcon={adding ? <CircularProgress size={14} /> : <AddIcon />}
          onClick={() => void add()}
          disabled={adding || !draft.trim()}
          sx={{ flexShrink: 0, alignSelf: "flex-start", height: 40 }}
        >
          {adding ? "Checking" : "Add"}
        </Button>
      </Box>
    </Box>
  );
}

