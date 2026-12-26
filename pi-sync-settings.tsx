// The Pi agent directory field, shared by the thing's Settings face and the Plugin Settings app.
import { Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import {
  ErrorLine,
  RowNote,
  type ThingSettingsProps,
  useAction,
  useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useRef, useState } from "react";

import type { PiSyncSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["agentDir"] as const;

type WriteRequest = {
  readonly draft: string;
  readonly sent: string;
};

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
  const latestWrite = useRef<WriteRequest>(undefined);
  const writeQueue = useRef<Promise<void>>(Promise.resolve());
  const save = () => {
    if (edit === undefined || draft === undefined) {
      return;
    }
    const sent = draft.trim();
    if (latestWrite.current?.sent === sent) {
      return;
    }
    if (latestWrite.current === undefined && sent === agentDir) {
      setDraft(undefined);
      return;
    }
    const request = { draft, sent };
    latestWrite.current = request;
    // Serialize configures so an older completion cannot overwrite a newer value.
    writeQueue.current = writeQueue.current.then(async () => {
      const result = await action.overlap((ctx) =>
        edit.configure({ agentDir: request.sent }, ctx),
      );
      if (latestWrite.current === request) {
        if (result.kind === "done") {
          setDraft((now) => (now === request.draft ? undefined : now));
        }
        latestWrite.current = undefined;
      }
    });
  };
  return (
    <Stack gap="large" align="stretch" data-pi-sync-settings="">
      <RowNote>{t("settingsNote")}</RowNote>
      {edit === undefined ? (
        <RowNote>
          {t(kept !== null ? "configKeptReadOnlyNote" : "readOnlyNote")}
        </RowNote>
      ) : null}
      <Stack gap="small" align="stretch">
        <Field.Root>
          <Field.Label>{t("agentDirLabel")}</Field.Label>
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
          <Field.Description>{t("agentDirHelp")}</Field.Description>
        </Field.Root>
        <ErrorLine text={action.error} />
      </Stack>
    </Stack>
  );
}
