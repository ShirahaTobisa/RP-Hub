        function installVariableHistoryRewind(ctx) {
            ctx.hooks.wrap('rebuildUiTemplateStateFromLogs', (_next, template, remaining) => {
                const kept = new Set(remaining); let removedField = false;
                for (const log of template.changeLog || []) if (!kept.has(log)) for (const [path, change] of Object.entries(log?.changes || {})) if (change) {
                    template.variableState = window.RPHubUiTemplateUtils.setUiTemplateValue(template.variableState, path, change.from);
                    removedField ||= change.from === undefined;
                }
                if (removedField) template.variableState = window.RPHubUiTemplateUtils.cloneUiObject(template.variableState);
            });
        }
