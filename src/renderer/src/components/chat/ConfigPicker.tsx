import {
  PromptInputSelect,
  PromptInputSelectContent,
  PromptInputSelectItem,
  PromptInputSelectTrigger,
  PromptInputSelectValue
} from '@/components/ai-elements/prompt-input'

/** An agent setting, such as its model or effort, as the chat's dropdown of the agent's choices. */
export function ConfigPicker({
  label,
  value,
  choices,
  onChange,
  disabled = false
}: {
  label: string
  value: string
  choices: readonly { value: string; name: string }[]
  onChange: (value: string) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <PromptInputSelect value={value} onValueChange={onChange} disabled={disabled}>
      <PromptInputSelectTrigger aria-label={label} title={label} className="min-w-0">
        <PromptInputSelectValue />
      </PromptInputSelectTrigger>
      <PromptInputSelectContent>
        {choices.map((choice) => (
          <PromptInputSelectItem key={choice.value} value={choice.value}>
            {choice.name}
          </PromptInputSelectItem>
        ))}
      </PromptInputSelectContent>
    </PromptInputSelect>
  )
}
