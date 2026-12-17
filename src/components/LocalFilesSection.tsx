import { useState } from "react";
import { Box, Button, IconButton, Tooltip, Typography, alpha } from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import CloudDoneOutlinedIcon from "@mui/icons-material/CloudDoneOutlined";
import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import { useNavigate } from "react-router-dom";
import { useLocalFiles } from "../contexts/LocalFilesContext";
import { forgetLocalFile } from "../lib/localFiles";
import { openUploadChoice, setOpenUploadChoice } from "../lib/storage/cloudSync";
import CloudUploadToggle from "./CloudUploadToggle";

const SHOWN = 6;

/** Desktop home screen: opening documents from this computer, and the ones opened before. */
export default function LocalFilesSection() {
  const { files, openFile } = useLocalFiles();
  const navigate = useNavigate();
  const [upload, setUpload] = useState(openUploadChoice);
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, SHOWN);

  return (
    <Box data-testid="local-files" sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
          On this computer
        </Typography>
        <Button size="small" variant="outlined" color="secondary" startIcon={<FolderOpenIcon />} onClick={() => void openFile()}>
          Open file
        </Button>
        <CloudUploadToggle
          checked={upload}
          onChange={(on) => {
            setUpload(on);
            setOpenUploadChoice(on);
          }}
        />
      </Box>
      {files.length === 0 ? (
        <Typography variant="caption" color="text.secondary">
          Open a Word, Markdown or text file, or drop one on this window. It's edited where it is.
        </Typography>
      ) : (
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 1 }}>
          {shown.map((file) => (
            <Box
              key={file.id}
              role="button"
              tabIndex={0}
              onClick={() => navigate(`/file/${file.id}`)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.target === event.currentTarget) navigate(`/file/${file.id}`);
              }}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                px: 1.25,
                py: 0.9,
                borderRadius: 1,
                border: "1px solid",
                borderColor: "divider",
                bgcolor: "background.paper",
                cursor: "pointer",
                "&:hover": { borderColor: "secondary.main" },
              }}
            >
              <Box
                sx={{
                  fontSize: "0.62rem",
                  fontWeight: 800,
                  px: 0.6,
                  py: 0.3,
                  borderRadius: 0.5,
                  color: "secondary.main",
                  bgcolor: (t) => alpha(t.palette.secondary.main, 0.12),
                }}
              >
                {file.format.toUpperCase()}
              </Box>
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Typography variant="body2" noWrap sx={{ fontWeight: 600, fontSize: "0.82rem" }}>
                  {file.name}
                </Typography>
                <Typography variant="caption" noWrap color="text.secondary" sx={{ display: "block", fontSize: "0.68rem" }} title={file.path}>
                  {file.path}
                </Typography>
              </Box>
              {file.upload && file.cloud && (
                <Tooltip title="Also in your account">
                  <CloudDoneOutlinedIcon sx={{ fontSize: 15, color: "text.secondary" }} />
                </Tooltip>
              )}
              <Tooltip title="Remove from this list (the file stays)">
                <IconButton
                  size="small"
                  aria-label={`Remove ${file.name} from the list`}
                  onClick={(event) => {
                    event.stopPropagation();
                    forgetLocalFile(file.id);
                  }}
                >
                  <CloseIcon sx={{ fontSize: 14 }} />
                </IconButton>
              </Tooltip>
            </Box>
          ))}
        </Box>
      )}
      {files.length > SHOWN && (
        <Button size="small" color="inherit" onClick={() => setAll((value) => !value)} sx={{ alignSelf: "flex-start" }}>
          {all ? "Show fewer" : `Show all ${files.length}`}
        </Button>
      )}
    </Box>
  );
}
