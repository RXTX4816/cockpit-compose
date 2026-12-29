import { useTranslation } from "react-i18next";
import { Badge, Button } from "@patternfly/react-core";
import { Tooltip } from "@rxtx4816/cockpit-plugin-base-react/components";
import { ArrowAltCircleDownIcon, BroomIcon, HistoryIcon, PlusCircleIcon } from "@patternfly/react-icons";
import { type Layout } from "../lib/layout";
import "./DashboardActionBar.css";

interface Props {
  layout?: Layout;
  /** Known downed stacks, or null while nothing has been scanned or taken down yet. */
  downedCount: number | null;
  onCreate: () => void;
  onDowned: () => void;
  onRestore: () => void;
  onPrune: () => void;
}

/** The dashboard's fixed bottom bar: actions that aren't tied to a listed stack. */
export function DashboardActionBar({ layout, downedCount, onCreate, onDowned, onRestore, onPrune }: Props) {
  const { t } = useTranslation();
  const badge = downedCount === null ? null : <Badge isRead className="dab-count">{downedCount}</Badge>;

  if (layout === "unix") {
    return (
      <div className="dab-bar dab-bar--unix">
        <button className="ur-key ur-key--up" onClick={onCreate}>[new]</button>
        <button className="ur-key dab-downed-key" onClick={onDowned}>{downedCount === null ? "[downed]" : `[downed ${downedCount}]`}</button>
        <button className="ur-key" onClick={onRestore}>[restore]</button>
        <button className="ur-key dab-prune" onClick={onPrune}>[prune images]</button>
      </div>
    );
  }

  if (layout === "minimal") {
    const downedLabel = downedCount === null
      ? t("downed_section.title")
      : `${t("downed_section.title")} (${downedCount})`;
    return (
      <div className="dab-bar dab-bar--minimal">
        <Tooltip content={t("downed_section.create_button")}>
          <Button variant="plain" size="sm" icon={<PlusCircleIcon />} onClick={onCreate} aria-label={t("downed_section.create_button")} />
        </Tooltip>
        <Tooltip content={t("downed_section.title")}>
          <Button variant="warning" size="sm" icon={<ArrowAltCircleDownIcon />} onClick={onDowned} aria-label={downedLabel}>
            {badge}
          </Button>
        </Tooltip>
        <Tooltip content={t("downed_section.restore_button")}>
          <Button variant="plain" size="sm" icon={<HistoryIcon />} onClick={onRestore} aria-label={t("downed_section.restore_button")} />
        </Tooltip>
        <div className="dab-prune">
          <Tooltip content={t("prune_global.button")}>
            <Button variant="plain" size="sm" icon={<BroomIcon />} onClick={onPrune} aria-label={t("prune_global.button")} />
          </Tooltip>
        </div>
      </div>
    );
  }

  return (
    <div className="dab-bar">
      <Button variant="primary" size="sm" icon={<PlusCircleIcon />} onClick={onCreate}>
        {t("downed_section.create_button")}
      </Button>
      <Button variant="warning" size="sm" icon={<ArrowAltCircleDownIcon />} onClick={onDowned}>
        {t("downed_section.title")}{badge && <> {badge}</>}
      </Button>
      <Button variant="secondary" size="sm" icon={<HistoryIcon />} onClick={onRestore}>
        {t("downed_section.restore_button")}
      </Button>
      <Button className="dab-prune" variant="secondary" size="sm" icon={<BroomIcon />} onClick={onPrune}>
        {t("prune_global.button")}
      </Button>
    </div>
  );
}
