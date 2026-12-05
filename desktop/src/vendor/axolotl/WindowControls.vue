<script setup lang="ts">
// Adapted from Axolotl WindowControls.vue
// (apps/app-frontend/src/components/ui/WindowControls.vue): the same three
// quiet circular buttons with enlarged hit areas, and the maximized state read
// again after the window stopped being resized. Axolotl asks its settings for
// native decorations and its theme store for a feature flag; this shell has
// neither, and its main window has no native frame on any platform.
import { getCurrentWindow } from '@tauri-apps/api/window'
import { onBeforeUnmount, onMounted, ref } from 'vue'

import Button from './buttons/Button.vue'
import MaximizeIcon from './icons/maximize.svg'
import MinimizeIcon from './icons/minimize.svg'
import RestoreIcon from './icons/restore.svg'
import XIcon from './icons/x.svg'
import { t } from '../../i18n'

const isMaximized = ref(false)
const unlistenResize = ref<(() => void) | null>(null)
let resizeTimer: ReturnType<typeof setTimeout> | undefined

onMounted(async () => {
    isMaximized.value = await getCurrentWindow().isMaximized()

    unlistenResize.value = await getCurrentWindow().onResized(() => {
        // Windows emits a burst of resize events while a game changes display mode.
        if (resizeTimer) clearTimeout(resizeTimer)
        resizeTimer = setTimeout(async () => {
            resizeTimer = undefined
            try {
                isMaximized.value = await getCurrentWindow().isMaximized()
            } catch (error) {
                console.warn('Failed to refresh maximized state after resize', error)
            }
        }, 100)
    })
})

onBeforeUnmount(() => {
    if (resizeTimer) clearTimeout(resizeTimer)
    if (unlistenResize.value) {
        unlistenResize.value()
    }
})

// The shell decides what closing means: to the tray, or out.
const handleClose = async () => {
    await getCurrentWindow().close()
}
</script>
<template>
    <section class="flex items-center gap-2" data-tauri-drag-region-exclude>
        <Button
            type="quiet"
            circular
            icon-only
            :label="t('window.minimize')"
            class="relative expanded-button"
            @click="() => getCurrentWindow().minimize()"
        >
            <MinimizeIcon />
        </Button>
        <Button
            type="quiet"
            circular
            icon-only
            :label="t(isMaximized ? 'window.restore' : 'window.maximize')"
            class="relative expanded-button"
            @click="() => getCurrentWindow().toggleMaximize()"
        >
            <RestoreIcon v-if="isMaximized" />
            <MaximizeIcon v-else />
        </Button>
        <Button
            type="quiet"
            color="red"
            interaction="filled"
            circular
            icon-only
            :label="t('close')"
            class="relative expanded-button close-button"
            @click="handleClose"
        >
            <XIcon />
        </Button>
    </section>
</template>
<style scoped>
.expanded-button::before {
    inset: -9px -6px;
    content: '';
    position: absolute;
}

.expanded-button.close-button::before {
    inset: -9px -9px -9px -6px;
}
</style>
