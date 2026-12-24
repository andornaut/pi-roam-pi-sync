// The Pi agent directory field, shared by the thing's Settings face and the Installation Settings app.
import { Input, Stack, Text } from "@earendil-works/elanor-react";
import {
  ErrorLine,
  RowNote,
  type ThingSettingsProps,
  useAction,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";

import type { PiSyncSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["agentDir"] as const;

/** The install-wide directory, editable where Edit is granted and read-only elsewhere. */
export function PiSyncSettingsForm({
  held,
  kept,
  readOnly,
}: ThingSettingsProps<typeof PiSyncSettingsKind, typeof SETTINGS_READ>) {
  const { agentDir } = held.data;
  const edit = readOnly || kept !== null ? undefined : held.can.edit;
  const action = useAction(held);
  const { t } = useMessages(messages);
  const [draft, setDraft] = useState<string>();
  const save = async () => {
    if (edit === undefined || draft === undefined) {
      return;
    }
    const sent = draft.trim();
    if (sent === agentDir && !action.pending) {
      setDraft(undefined);
      return;
    }
    const result = await action.overlap((ctx) =>
      edit.configure({ agentDir: sent }, ctx),
    );
    if (result.kind === "done") {
      setDraft((now) => (now === draft ? undefined : now));
    }
  };
  return (
    <Stack gap="small" data-pi-sync-settings="">
      <RowNote>{t("settingsNote")}</RowNote>
      <Stack gap="xxSmall">
        <Text>{t("agentDirLabel")}</Text>
        {edit === undefined ? (
          <Text data-agent-dir="">
            {agentDir === "" ? t("agentDirDefault") : agentDir}
          </Text>
        ) : (
          <Input
            data-agent-dir=""
            aria-label={t("agentDirLabel")}
            value={draft ?? agentDir}
            placeholder={t("agentDirPlaceholder")}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onBlur={save}
          />
        )}
        <RowNote>{t("agentDirHelp")}</RowNote>
        <ErrorLine text={action.error} />
      </Stack>
    </Stack>
  );
}
