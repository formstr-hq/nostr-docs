import { useEffect, useState } from "react";
import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { useBlossomServers } from "../contexts/BlossomContext";
import { canUseServer } from "../blossom/serverCheck";
import StorageServerPicker from "./StorageServerPicker";

type Props = {
  open: boolean;
  onClose: () => void;
};

/**
 * Shown right after login when the account has no storage server chosen yet
 * (nothing in its profile), and whenever an upload needs one.
 */
export default function ChooseStorageServerDialog({ open, onClose }: Props) {
  const { selectedServer, selectServer, checks } = useBlossomServers();
  const [picked, setPicked] = useState<string | null>(selectedServer);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setPicked(selectedServer);
      setError("");
    }
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const save = async () => {
    if (!picked) return;
    setSaving(true);
    setError("");
    try {
      await selectServer(picked);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save your choice.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={saving ? undefined : onClose}
      maxWidth="sm"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 1.5,
          border: "1px solid",
          borderColor: "divider",
          backgroundImage: "none",
          bgcolor: "background.paper",
        },
      }}
    >
      <DialogTitle>Choose where your pages are stored</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Large pages and attached files are encrypted on this device and
          uploaded to a Blossom server. The server only ever sees encrypted
          data. Your choice is saved to your Nostr profile, so other devices
          use it too.
        </Typography>
        <StorageServerPicker value={picked} onChange={setPicked} />
        {error && (
          <Typography variant="body2" color="error" sx={{ mt: 1 }} role="alert">
            {error}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Later
        </Button>
        <Button
          variant="contained"
          onClick={() => void save()}
          disabled={saving || !picked || !canUseServer(picked ? checks[picked] : undefined)}
          startIcon={saving ? <CircularProgress size={14} /> : undefined}
        >
          Use this server
        </Button>
      </DialogActions>
    </Dialog>
  );
}
