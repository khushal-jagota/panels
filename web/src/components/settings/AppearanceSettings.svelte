<script lang="ts">
  import SegmentedControl from "../SegmentedControl.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { APPEARANCE_CHOICES, COLOUR_CHOICES, appearance, setAppearance, setColour, type AppearanceChoice, type ColourChoice } from "../../lib/appearance.svelte";
  import { wideLayout } from "../../lib/stage/frame.svelte";

</script>

<SettingsPage title="Appearance">
  <SettingsSection first>
    <SettingsRow label="Theme" stack description="System follows this device’s setting. Each device keeps its own choice.">
      {#snippet control()}
        <SegmentedControl name="appearance" label="Theme" options={APPEARANCE_CHOICES.map((option) => ({ ...option }))}
          bind:value={() => appearance.choice, (value) => setAppearance((value ?? "system") as AppearanceChoice)} />
      {/snippet}
    </SettingsRow>
    {#if wideLayout.current}
      <SettingsRow label="Colour" stack description="Calm softens the frame, the cards and the characters. Still also stops the frame changing colour.">
        {#snippet control()}
          <SegmentedControl name="colour" label="Colour" options={COLOUR_CHOICES.map((option) => ({ ...option }))}
            bind:value={() => appearance.colour, (value) => setColour((value ?? "calm") as ColourChoice)} />
        {/snippet}
      </SettingsRow>
    {/if}
  </SettingsSection>
</SettingsPage>
