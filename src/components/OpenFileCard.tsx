import { useSyncExternalStore } from "react";
import { Box, Switch, Tooltip, Typography, alpha } from "@mui/material";
import FolderOpenOutlinedIcon from "@mui/icons-material/FolderOpenOutlined";
import { useLocalFiles } from "../contexts/LocalFilesContext";
import { useUser } from "../contexts/UserContext";
import { onLocalFiles, setSyncAllFiles, syncAllFiles } from "../lib/localFiles";

/** Desktop: sits next to the "New page" card, in the same style. Opens a .docx or .md file. */
export default function OpenFileCard() {
  const { openFile } = useLocalFiles();
  const { user, loginModal } = useUser();
  const syncAll = useSyncExternalStore(onLocalFiles, syncAllFiles);

  return (
    <Box
      data-testid="open-file-card"
      role="button"
      tabIndex={0}
      onClick={() => void openFile()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void openFile();
        }
      }}
      sx={{
        position: "relative",
        borderRadius: 1.5,
        border: "1.5px dashed",
        borderColor: (t) => alpha(t.palette.text.primary, 0.12),
        bgcolor: (t) => alpha(t.palette.text.primary, 0.02),
        minHeight: 190,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 1.5,
        cursor: "pointer",
        transition: "all 0.18s ease",
        "&:hover": {
          borderColor: "secondary.main",
          bgcolor: (t) => alpha(t.palette.secondary.main, 0.04),
          transform: "translateY(-3px)",
        },
        "&:focus-visible": { outline: "2px solid", outlineColor: "secondary.main", outlineOffset: 2 },
      }}
    >
      <Box
        sx={{
          width: 36,
          height: 36,
          borderRadius: 1,
          bgcolor: (t) => alpha(t.palette.text.primary, 0.06),
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "text.secondary",
        }}
      >
        <FolderOpenOutlinedIcon sx={{ fontSize: 20 }} />
      </Box>
      <Box sx={{ textAlign: "center" }}>
        <Typography variant="body2" sx={{ fontWeight: 600, color: "text.secondary" }}>
          Open a file
        </Typography>
        <Typography variant="caption" sx={{ color: "text.disabled" }}>
          Word or Markdown · Ctrl+O
        </Typography>
      </Box>

      <Tooltip
        title={
          user
            ? "Every file you open keeps an encrypted copy in your account"
            : "Sign in to keep an encrypted copy of your files in your account"
        }
      >
        <Box
          data-testid="open-file-sync"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          sx={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 1.5,
            py: 0.25,
            borderTop: "1px solid",
            borderColor: (t) => alpha(t.palette.text.primary, 0.08),
            cursor: "default",
          }}
        >
          <Typography variant="caption" sx={{ color: "text.secondary", fontWeight: 500 }}>
            Sync files to my account
          </Typography>
          <Switch
            size="small"
            color="secondary"
            checked={syncAll}
            inputProps={{ "aria-label": "Sync files to my account" }}
            onChange={(event) => {
              setSyncAllFiles(event.target.checked);
              if (event.target.checked && !user) void loginModal();
            }}
          />
        </Box>
      </Tooltip>
    </Box>
  );
}
