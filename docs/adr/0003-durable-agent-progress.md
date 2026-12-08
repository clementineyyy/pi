# Durable user-visible agent progress

The conversation should show one concise summary of the current agent step, with a collapsible list of meaningful steps and their statuses. Persist these user-visible summaries with the conversation so reconnecting or reopening it restores progress; do not expose internal reasoning or full command details. Keep the collapsed summary on the current step while running and show the final task state when it ends.
