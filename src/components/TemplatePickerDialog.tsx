import {
  Box,
  ButtonBase,
  Dialog,
  DialogContent,
  DialogTitle,
  Typography,
  alpha,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import AssignmentOutlinedIcon from "@mui/icons-material/AssignmentOutlined";
import DateRangeOutlinedIcon from "@mui/icons-material/DateRangeOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import FormatListBulletedIcon from "@mui/icons-material/FormatListBulleted";
import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import MailOutlineIcon from "@mui/icons-material/MailOutline";
import MenuBookOutlinedIcon from "@mui/icons-material/MenuBookOutlined";
import ReceiptLongOutlinedIcon from "@mui/icons-material/ReceiptLongOutlined";
import TodayOutlinedIcon from "@mui/icons-material/TodayOutlined";
import WorkOutlineIcon from "@mui/icons-material/WorkOutline";
import type { DocumentTemplate } from "../lib/docTemplates";
import { DOCUMENT_TEMPLATES } from "../lib/docTemplates";

const KIND_ICONS: Record<DocumentTemplate["kind"], typeof WorkOutlineIcon> = {
  resume: WorkOutlineIcon,
  letterhead: DescriptionOutlinedIcon,
  "cover-letter": MailOutlineIcon,
  invoice: ReceiptLongOutlinedIcon,
  "project-brief": AssignmentOutlinedIcon,
  "daily-planner": TodayOutlinedIcon,
  "weekly-planner": DateRangeOutlinedIcon,
  journal: MenuBookOutlinedIcon,
  "journal-index": FormatListBulletedIcon,
  "meeting-notes": GroupsOutlinedIcon,
};

function Bar({ width, height = 3, opacity = 0.18 }: { width: string; height?: number; opacity?: number }) {
  return (
    <Box
      sx={{
        width,
        height,
        borderRadius: 0.5,
        bgcolor: (theme) => alpha(theme.palette.text.primary, opacity),
      }}
    />
  );
}

/** Preview height shared by both shapes so cards in a row line up. */
const PREVIEW_HEIGHT = 119;

/**
 * Page templates preview as a paper sheet; notes templates (and the blank
 * page, which opens on the notes canvas) as a flat, continuous note.
 */
function previewShape(template?: DocumentTemplate) {
  const isPage = template?.layout.canvasType === "page";
  return isPage
    ? { width: 92, height: PREVIEW_HEIGHT }
    : { width: "100%", maxWidth: 150, height: PREVIEW_HEIGHT };
}

function MiniPreview({ template }: { template?: DocumentTemplate }) {
  if (!template) {
    return (
      <Box
        sx={{
          ...previewShape(),
          borderRadius: 0.75,
          border: "1.5px dashed",
          borderColor: (theme) => alpha(theme.palette.text.primary, 0.2),
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "text.secondary",
        }}
      >
        <AddIcon sx={{ fontSize: 26 }} />
      </Box>
    );
  }

  const isPage = template.layout.canvasType === "page";
  return (
    <Box
      sx={{
        ...previewShape(template),
        borderRadius: 0.75,
        ...(isPage
          ? {
              bgcolor: "background.paper",
              boxShadow: 2,
              borderTop: `3px solid ${template.accent}`,
            }
          : {
              // No sheet: the note runs on and fades out instead of ending
              // at a page edge.
              borderLeft: `3px solid ${template.accent}`,
              maskImage: "linear-gradient(to bottom, #000 70%, transparent)",
            }),
        p: 0.9,
        display: "flex",
        flexDirection: "column",
        gap: 0.45,
        overflow: "hidden",
      }}
    >
      {template.kind === "resume" && (
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "1.6fr 1fr",
            gap: 0.6,
            flex: 1,
            minHeight: 0,
          }}
        >
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.45, minWidth: 0 }}>
            <Bar width="68%" height={5} opacity={0.55} />
            <Bar width="92%" height={2} />
            <Box sx={{ height: 3 }} />
            <Bar width="34%" height={3} opacity={0.3} />
            <Bar width="100%" height={2} />
            <Bar width="94%" height={2} />
            <Bar width="88%" height={2} />
            <Box sx={{ height: 3 }} />
            <Bar width="42%" height={3} opacity={0.3} />
            <Bar width="100%" height={2} />
            <Bar width="90%" height={2} />
          </Box>
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              gap: 0.45,
              borderLeft: "1px solid",
              borderColor: (theme) => alpha(theme.palette.text.primary, 0.1),
              bgcolor: (theme) => alpha(theme.palette.text.primary, 0.04),
              borderRadius: 0.5,
              p: 0.45,
              minWidth: 0,
            }}
          >
            <Bar width="74%" height={3} opacity={0.35} />
            <Bar width="92%" height={2} />
            <Bar width="82%" height={2} />
            <Box sx={{ height: 3 }} />
            <Bar width="58%" height={3} opacity={0.35} />
            <Bar width="90%" height={2} />
            <Bar width="70%" height={2} />
          </Box>
        </Box>
      )}

      {template.kind === "letterhead" && (
        <>
          <Bar width="46%" height={4} opacity={0.5} />
          <Bar width="64%" height={2} />
          <Box sx={{ height: 6 }} />
          <Bar width="30%" height={2} />
          <Box sx={{ height: 3 }} />
          <Bar width="100%" height={2} />
          <Bar width="96%" height={2} />
          <Bar width="90%" height={2} />
          <Bar width="98%" height={2} />
          <Bar width="72%" height={2} />
          <Box sx={{ height: 6 }} />
          <Bar width="34%" height={2} opacity={0.3} />
        </>
      )}

      {template.kind === "cover-letter" && (
        <>
          <Bar width="42%" height={5} opacity={0.5} />
          <Bar width="58%" height={2} />
          <Box sx={{ height: 5 }} />
          <Bar width="36%" height={2} />
          <Box sx={{ height: 6 }} />
          <Bar width="100%" height={2} />
          <Bar width="95%" height={2} />
          <Bar width="100%" height={2} />
          <Bar width="88%" height={2} />
          <Box sx={{ height: 5 }} />
          <Bar width="100%" height={2} />
          <Bar width="82%" height={2} />
        </>
      )}

      {template.kind === "invoice" && (
        <>
          <Bar width="38%" height={5} opacity={0.55} />
          <Bar width="54%" height={2} />
          <Box sx={{ height: 5 }} />
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 14px 20px", gap: 0.4 }}>
            <Bar width="100%" height={2} opacity={0.35} />
            <Bar width="100%" height={2} opacity={0.35} />
            <Bar width="100%" height={2} opacity={0.35} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
            <Bar width="100%" height={2} />
          </Box>
          <Box sx={{ height: 4 }} />
          <Bar width="40%" height={3} opacity={0.35} />
        </>
      )}

      {template.kind === "project-brief" && (
        <>
          <Bar width="48%" height={5} opacity={0.55} />
          <Bar width="72%" height={2} />
          <Box sx={{ height: 3 }} />
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.7, flex: 1 }}>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.45 }}>
              <Bar width="48%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="92%" height={2} />
              <Bar width="60%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="84%" height={2} />
            </Box>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.45 }}>
              <Bar width="54%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="88%" height={2} />
              <Bar width="46%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="76%" height={2} />
            </Box>
          </Box>
        </>
      )}

      {template.kind === "daily-planner" && (
        <>
          <Bar width="55%" height={5} opacity={0.55} />
          <Bar width="78%" height={2} />
          <Box sx={{ height: 3 }} />
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 0.7, flex: 1 }}>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.45 }}>
              <Bar width="62%" height={3} opacity={0.35} />
              {[0, 1, 2].map((i) => (
                <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
                  <Box sx={{ width: 4, height: 4, borderRadius: "50%", bgcolor: (t) => alpha(t.palette.text.primary, 0.25) }} />
                  <Bar width="80%" height={2} />
                </Box>
              ))}
              <Bar width="50%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="90%" height={2} />
            </Box>
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.45 }}>
              <Bar width="46%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="92%" height={2} />
              <Bar width="70%" height={2} />
              <Box sx={{ height: 2 }} />
              <Bar width="56%" height={3} opacity={0.35} />
              <Bar width="100%" height={2} />
              <Bar width="84%" height={2} />
            </Box>
          </Box>
        </>
      )}

      {template.kind === "weekly-planner" && (
        <>
          <Bar width="52%" height={5} opacity={0.55} />
          <Bar width="76%" height={2} />
          <Box sx={{ height: 3 }} />
          <Box sx={{ display: "grid", gridTemplateColumns: "18px 1fr 1fr", gap: 0.45, flex: 1 }}>
            {Array.from({ length: 7 }).map((_, i) => (
              <Box key={i} sx={{ display: "contents" }}>
                <Bar width="100%" height={2} opacity={0.2} />
                <Bar width="100%" height={2} />
                <Bar width="100%" height={2} opacity={0.7} />
              </Box>
            ))}
          </Box>
        </>
      )}

      {template.kind === "journal" && (
        <>
          <Bar width="42%" height={5} opacity={0.55} />
          <Bar width="60%" height={2} />
          <Box sx={{ height: 3 }} />
          <Bar width="46%" height={3} opacity={0.35} />
          <Bar width="100%" height={2} />
          <Bar width="94%" height={2} />
          <Bar width="88%" height={2} />
          <Box sx={{ height: 3 }} />
          <Bar width="40%" height={3} opacity={0.35} />
          <Bar width="100%" height={2} />
          <Bar width="80%" height={2} />
          <Box sx={{ height: 4 }} />
          <Box sx={{ borderLeft: "2px solid", borderColor: (t) => alpha(t.palette.text.primary, 0.2), pl: 0.6 }}>
            <Bar width="82%" height={2} />
          </Box>
        </>
      )}

      {template.kind === "journal-index" && (
        <>
          <Bar width="52%" height={5} opacity={0.55} />
          <Bar width="74%" height={2} />
          <Box sx={{ height: 3 }} />
          <Bar width="36%" height={3} opacity={0.35} />
          {[0, 1, 2, 3].map((i) => (
            <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
              <Box sx={{ width: 4, height: 4, borderRadius: "50%", bgcolor: (t) => alpha(t.palette.text.primary, 0.28) }} />
              <Bar width={`${72 + i * 4}%`} height={2} />
            </Box>
          ))}
          <Box sx={{ height: 3 }} />
          <Bar width="44%" height={3} opacity={0.35} />
          <Bar width="88%" height={2} />
        </>
      )}

      {template.kind === "meeting-notes" && (
        <>
          <Bar width="56%" height={5} opacity={0.55} />
          <Bar width="70%" height={2} />
          <Box sx={{ height: 3 }} />
          <Bar width="44%" height={3} opacity={0.35} />
          {[0, 1, 2].map((i) => (
            <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 0.4 }}>
              <Box sx={{ width: 4, height: 4, border: "1px solid", borderColor: (t) => alpha(t.palette.text.primary, 0.25), borderRadius: 0.3 }} />
              <Bar width="74%" height={2} />
            </Box>
          ))}
          <Box sx={{ height: 2 }} />
          <Bar width="38%" height={3} opacity={0.35} />
          <Bar width="100%" height={2} />
          <Bar width="92%" height={2} />
          <Bar width="84%" height={2} />
        </>
      )}
    </Box>
  );
}

function TemplateCard({
  template,
  onClick,
}: {
  template?: DocumentTemplate;
  onClick: () => void;
}) {
  const Icon = template ? KIND_ICONS[template.kind] : AddIcon;
  const title = template?.name ?? "Blank page";
  const description =
    template?.description ?? "Start with an empty page and build it your way.";

  return (
    <ButtonBase
      onClick={onClick}
      aria-label={`Start with ${title}`}
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        textAlign: "left",
        p: 1.4,
        borderRadius: 1.5,
        border: "1px solid",
        borderColor: "divider",
        bgcolor: "background.paper",
        transition: "transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease",
        "&:hover": {
          borderColor: template?.accent ?? "secondary.main",
          transform: "translateY(-2px)",
          boxShadow: 3,
        },
      }}
    >
      <Box
        sx={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          py: 1.4,
          borderRadius: 1,
          bgcolor: (theme) => alpha(theme.palette.text.primary, 0.03),
        }}
      >
        <MiniPreview template={template} />
      </Box>

      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mt: 1.25 }}>
        <Icon sx={{ fontSize: 17, color: template?.accent ?? "text.secondary" }} />
        <Typography sx={{ fontWeight: 700, fontSize: "0.83rem" }}>{title}</Typography>
      </Box>
      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ mt: 0.35, fontSize: "0.72rem", lineHeight: 1.35 }}
      >
        {description}
      </Typography>
    </ButtonBase>
  );
}

export function TemplatePickerDialog({
  open,
  onClose,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  /** `null` selects a blank page. */
  onSelect: (template: DocumentTemplate | null) => void;
}) {
  const gridSx = {
    display: "grid",
    gridTemplateColumns: {
      xs: "repeat(2, minmax(0, 1fr))",
      sm: "repeat(3, minmax(0, 1fr))",
    },
    gap: 1.5,
  };
  const documents = DOCUMENT_TEMPLATES.filter(
    (template) => template.category === "documents",
  );
  const notes = DOCUMENT_TEMPLATES.filter(
    (template) => template.category === "notes",
  );

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle sx={{ fontWeight: 800 }}>Start a new page</DialogTitle>
      <DialogContent sx={{ pb: 3 }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
          Pick a template or start blank. You can change the page setup, fonts and
          styles at any time.
        </Typography>

        <Typography
          variant="overline"
          sx={{ display: "block", fontWeight: 800, color: "text.secondary", letterSpacing: "0.1em" }}
        >
          Documents
        </Typography>
        <Box sx={{ ...gridSx, mt: 1 }}>
          <TemplateCard onClick={() => onSelect(null)} />
          {documents.map((template) => (
            <TemplateCard
              key={template.id}
              template={template}
              onClick={() => onSelect(template)}
            />
          ))}
        </Box>

        {notes.length > 0 && (
          <>
            <Typography
              variant="overline"
              sx={{
                display: "block",
                mt: 3,
                fontWeight: 800,
                color: "text.secondary",
                letterSpacing: "0.1em",
              }}
            >
              Notes
            </Typography>
            <Box sx={{ ...gridSx, mt: 1 }}>
              {notes.map((template) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  onClick={() => onSelect(template)}
                />
              ))}
            </Box>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
