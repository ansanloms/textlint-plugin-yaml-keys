module.exports = {
  plugins: {
    "@ansanloms/textlint-plugin-yaml-keys": {
      extensions: [".json"],
      files: [
        { include: ["**/*.{yaml,yml}"], keys: ["description"] },
        { include: ["**/*.json"], keys: ["description"], quoted: true },
      ],
    },
  },
  filters: {},
  rules: {
    "no-todo": true,
  },
};
