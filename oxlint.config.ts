import { defineConfig } from "oxlint"
import { recommended, effectNative } from "@effect/tsgo/oxlint-presets"

export default defineConfig({
  extends: [recommended, effectNative],
  rules: {}
})
