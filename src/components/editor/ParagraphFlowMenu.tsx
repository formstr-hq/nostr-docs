import { useState } from "react";
import { IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip } from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import ViewAgendaOutlinedIcon from "@mui/icons-material/ViewAgendaOutlined";
import { useEditorState, type Editor } from "@tiptap/react";
import { selectionFlow } from "./extensions/ParagraphFlow";
import type { FlowRule } from "../../lib/pageFlow";

const ITEMS: { rule: FlowRule; label: string; hint: string }[] = [
  { rule: "keepWithNext", label: "Keep with next", hint: "On the same page as the paragraph after it" },
  { rule: "keepLinesTogether", label: "Keep lines together", hint: "Never split over two pages" },
  { rule: "pageBreakBefore", label: "Page break before", hint: "Always starts a new page" },
  { rule: "widowControl", label: "Widow and orphan control", hint: "No single line left alone at a page's top or bottom" },
];

/**
 * Where pages may break around the paragraphs in the selection (see
 * ParagraphFlow). Shown in the editor's toolbar wherever pages can split.
 */
export default function ParagraphFlowMenu({ editor }: { editor: Editor }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const flow = useEditorState({ editor, selector: ({ editor: e }) => (e ? selectionFlow(e.state) : null) });
  return (
    <>
      <Tooltip title="Pagination: keep with next, keep lines together, …">
        <span>
          <IconButton
            size="small"
            aria-label="Paragraph pagination"
            aria-haspopup="menu"
            disabled={!flow}
            onClick={(event) => setAnchor(event.currentTarget)}
            sx={{ p: 0.75 }}
          >
            <ViewAgendaOutlinedIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </span>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        open={!!anchor && !!flow}
        onClose={() => setAnchor(null)}
        slotProps={{ paper: { sx: { minWidth: 260, p: 0.5 } } }}
      >
        {flow &&
          ITEMS.map(({ rule, label, hint }) => (
            <MenuItem
              key={rule}
              role="menuitemcheckbox"
              aria-checked={flow[rule]}
              onClick={() => editor.chain().focus().setParagraphFlow(rule, !flow[rule]).run()}
            >
              <ListItemIcon>{flow[rule] && <CheckIcon fontSize="small" />}</ListItemIcon>
              <ListItemText
                primary={label}
                secondary={hint}
                primaryTypographyProps={{ fontSize: "0.84rem", fontWeight: 500 }}
                secondaryTypographyProps={{ fontSize: "0.72rem" }}
              />
            </MenuItem>
          ))}
      </Menu>
    </>
  );
}
