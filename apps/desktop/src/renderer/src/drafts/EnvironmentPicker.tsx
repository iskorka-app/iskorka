import { ENVIRONMENT_GROUPS, ENVIRONMENT_LABELS } from '../../../shared/drafts.ts';
import type { Environment } from '../../../shared/drafts.ts';
import { GroupedSelect } from '../controls/GroupedSelect.tsx';
import type { SelectGroup } from '../controls/GroupedSelect.tsx';

interface EnvironmentPickerProps {
  environment: Environment;
  /** Where this tab may go: a file tab stays with its language's engine. */
  environments: readonly Environment[];
  onChange: (environment: Environment) => void;
  onOpenChange?: (open: boolean) => void;
  label?: string;
  testId?: string;
  className?: string;
}

/** The picker's groups, each option with the line that tells it from its neighbours. */
function environmentGroups(environments: readonly Environment[]): Array<SelectGroup<Environment>> {
  return ENVIRONMENT_GROUPS.map((group) => ({
    label: group.label,
    options: group.options
      .filter((option) => environments.includes(option.environment))
      .map((option) => ({ value: option.environment, label: option.label, description: option.description })),
  })).filter((group) => group.options.length > 0);
}

// Where the shown draft runs, at the right end of the title bar, grouped by
// language: switching a draft to Elixir is choosing BEAM. New drafts start in
// the one chosen in Settings → Run, which uses this picker too.
export function EnvironmentPicker({
  environment,
  environments,
  onChange,
  onOpenChange,
  label = 'Where this draft runs',
  testId = 'environment-picker',
  className = 'environment-picker',
}: EnvironmentPickerProps) {
  return (
    <GroupedSelect
      value={environment}
      groups={environmentGroups(environments)}
      buttonLabel={ENVIRONMENT_LABELS[environment]}
      label={label}
      testId={testId}
      className={className}
      onChange={onChange}
      onOpenChange={onOpenChange}
    />
  );
}
