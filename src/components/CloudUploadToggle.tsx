import { Box, Switch, Tooltip, Typography } from "@mui/material";
import CloudUploadOutlinedIcon from "@mui/icons-material/CloudUploadOutlined";

/** Desktop: the "Also upload to my servers" switch, for one file or for files opened from now on. */
export default function CloudUploadToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Tooltip title="The file stays on this computer. With this on, it's also uploaded, encrypted, to your account after it opens and after every save, so it's backed up and opens on your other devices.">
      <Box
        component="label"
        sx={{ display: "inline-flex", alignItems: "center", gap: 0.5, cursor: "pointer", color: "text.secondary" }}
      >
        <Switch
          size="small"
          color="secondary"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          slotProps={{ input: { "aria-label": "Also upload to my servers" } }}
        />
        <CloudUploadOutlinedIcon sx={{ fontSize: 15 }} />
        <Typography variant="caption" sx={{ fontWeight: 600, whiteSpace: "nowrap" }}>
          Also upload to my servers
        </Typography>
      </Box>
    </Tooltip>
  );
}
