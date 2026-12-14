import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text } from "react-native";
import { coderSettings } from "../shared/coder";

export function CoderSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(coderSettings);
  const [url, setUrl] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);

  if (settings.status !== "ready") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted }}>
        {settings.status === "loading" ? "Loading…" : `Settings unavailable: ${settings.error}`}
      </Text>
    );
  }
  const values = settings.values;
  return (
    <SettingsSection title="Coder deployment">
      <SettingsCard>
        <SettingsInput
          label="URL"
          hint="For example https://coder.example.com"
          initialValue={values.url}
          placeholder="https://coder.example.com"
          onChangeText={setUrl}
        />
        <SettingsInput
          label="Session token"
          hint="Create one with Coder's Account > Tokens page. Stored on this daemon in plain JSON."
          initialValue={values.token}
          secureTextEntry
          onChangeText={setToken}
        />
        <SettingsAction
          label="Save"
          error={settings.saveError ?? undefined}
          actionLabel={settings.saving ? "Saving…" : "Save"}
          disabled={settings.saving || (url === null && token === null)}
          onPress={() =>
            void settings.save(
              { url: (url ?? values.url).trim(), token: (token ?? values.token).trim() },
              settings.revision,
            )
          }
        />
      </SettingsCard>
    </SettingsSection>
  );
}
