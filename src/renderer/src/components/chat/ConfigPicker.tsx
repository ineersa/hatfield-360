import {
  PromptInputSelect,
  PromptInputSelectContent,
  PromptInputSelectItem,
  PromptInputSelectTrigger,
  PromptInputSelectValue
} from '@/components/ai-elements/prompt-input'
import { cn } from '@/lib/class-names'

/** An agent setting, such as its model or effort, as the chat's dropdown of the agent's choices. */
export function ConfigPicker({
  label,
  value,
  choices,
  onChange,
  disabled = false,
  triggerClassName
}: {
  label: string
  value: string
  choices: readonly { value: string; name: string }[]
  onChange: (value: string) => void
  disabled?: boolean
  triggerClassName?: string
}): React.JSX.Element {
  return (
    <PromptInputSelect value={value} onValueChange={onChange} disabled={disabled}>
      <PromptInputSelectTrigger
        aria-label={label}
        title={label}
        className={cn('min-w-0', triggerClassName)}
      >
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
