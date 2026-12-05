module.exports = Object.fromEntries([
  ["Fraunces", "100..900"], ["IBM Plex Mono", "500;600"], ["Instrument Sans", "400..700"],
].map(([family, weight]) => [
  `https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}:wght@${weight}&display=swap`,
  `@font-face { font-family: '${family}'; src: local('Arial'); }`,
]));
