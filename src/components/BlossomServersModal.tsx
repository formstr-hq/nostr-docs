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
import { BUILD_SERVERS } from "../blossom/servers";
import { canUseServer } from "../blossom/serverCheck";
import StorageServerPicker from "./StorageServerPicker";

type Props = {
  open: boolean;
  onClose: () => void;
};

export default function BlossomServersModal({ open, onClose }: Props) {
  const { selectedServer, selectServer, checks, servers } = useBlossomServers();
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
    if (!picked || picked === selectedServer) {
      onClose();
      return;
    }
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
      <DialogTitle>Storage server</DialogTitle>

      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Pages larger than a Nostr event, and files you attach, are encrypted
          and uploaded to the server you choose here. Smaller pages stay on
          your relays. The list is saved to your Nostr profile and shared with
          Formstr Sheets and Drive; changing it asks your signer to approve.
        </Typography>

        {BUILD_SERVERS.length > 0 ? (
          <Typography variant="body2">
            This build stores files on {servers.join(", ")}.
          </Typography>
        ) : (
          <StorageServerPicker value={picked} onChange={setPicked} allowRemove />
        )}

        {error && (
          <Typography variant="body2" color="error" sx={{ mt: 1 }} role="alert">
            {error}
          </Typography>
        )}
      </DialogContent>

      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => void save()}
          disabled={saving || !picked || !canUseServer(picked ? checks[picked] : undefined)}
          startIcon={saving ? <CircularProgress size={14} /> : undefined}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
