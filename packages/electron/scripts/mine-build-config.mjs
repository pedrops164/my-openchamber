// Fork-only: builds a separate "My OpenChamber" desktop app that installs next to the official one.
// Own name, appId (=> own data dir, own LaunchAgent) and icons; nothing else differs from the release config.
const RELEASE_ICONS = 'resources/icons';
export const MINE_ICONS = 'resources/icons-mine';
export const MINE_PRODUCT_NAME = 'My OpenChamber';
export const MINE_APP_ID = 'dev.pedro.myopenchamber';

const mineIcon = (file) => (file?.startsWith(`${RELEASE_ICONS}/`) ? `${MINE_ICONS}${file.slice(RELEASE_ICONS.length)}` : file);

export const mineBuildConfig = (releaseConfig) => {
  const config = structuredClone(releaseConfig);
  config.appId = MINE_APP_ID;
  config.productName = MINE_PRODUCT_NAME;
  config.directories = { ...config.directories, buildResources: MINE_ICONS };
  // Own executable name => own window class on Linux, so the dock does not group it with the stock app.
  config.linux = {
    ...config.linux,
    executableName: 'my-openchamber',
    desktop: { entry: { ...config.linux.desktop?.entry, Name: MINE_PRODUCT_NAME, Icon: 'my-openchamber', StartupWMClass: 'my-openchamber' } },
  };
  config.extraResources = config.extraResources.map((entry) => ({ ...entry, from: mineIcon(entry.from) }));
  for (const platform of ['mac', 'win', 'linux']) config[platform].icon = mineIcon(config[platform].icon);
  for (const key of ['installerIcon', 'uninstallerIcon', 'installerHeaderIcon']) {
    if (config.nsis?.[key]) config.nsis[key] = mineIcon(config.nsis[key]);
  }
  // No compiled Assets.car (needs Xcode's actool): let macOS use icon.icns instead.
  if (config.mac.extendInfo) delete config.mac.extendInfo.CFBundleIconName;
  delete config.publish; // never publish / auto-update from upstream's feed
  return config;
};
