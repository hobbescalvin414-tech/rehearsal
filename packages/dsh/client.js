window.__ModuleLoader__.load({
  id: 'dsh-rehearsal',
  factory(require) {
    const React = require('react')
    const prefix = '/rehearse '

    function Toggle({ input }) {
      const state = React.useSyncExternalStore(
        notify => input.state.subscribe(notify),
        () => input.state.getSnapshot()
      )
      const active = state.draft.startsWith(prefix) || state.draft === prefix.trim()
      // setDraft flattens reference chips. Only add the command to an empty
      // editor, and let the native command chip own a draft in progress.
      const locked = !!state.draft && state.draft !== prefix && state.draft !== prefix.trim()
      return React.createElement('button', {
        type: 'button',
        'aria-pressed': active,
        disabled: locked || state.phase === 'submitting',
        title: locked ? '请在空输入框中切换，或在问题前输入 /rehearse ' : '仅本次试讲，最多两轮追问，会增加模型用量',
        style: {
          borderRadius: '12px', padding: '3px 9px', fontSize: '12px',
          color: active ? 'white' : 'inherit', background: active ? '#2861c6' : 'transparent',
          border: '1px solid currentColor', opacity: locked && !active ? 0.5 : 1
        },
        onClick() {
          input.setDraft(active ? '' : prefix)
          input.focus()
        }
      }, active ? '试讲 ×2' : '试讲')
    }

    return {
      inject: ['slots', 'sessions', 'uiConversation'],
      apply(ctx) {
        const name = 'conversation.input.left'
        ctx.slots.inject(name, () => ctx.slots.register({
          name, id: 'dsh-rehearsal',
          inject(sessionId) {
            const scope = ctx.sessions.scope(sessionId)
            return { input: scope.get('conversation').input.for(scope) }
          }
        }, Toggle))
      }
    }
  }
})


