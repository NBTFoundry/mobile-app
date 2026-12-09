#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
// Patches only the named native target's Release configuration for manual code signing
// without altering Debug or CocoaPods targets in the Xcode project.
// @ts-check
'use strict';

const fs = require('node:fs');
const xcode = require('xcode');

const [, , pbxprojPath, targetName, teamId, identity, profileUuid] = process.argv;

if (!pbxprojPath || !targetName || !teamId || !identity || !profileUuid || process.argv.length !== 7) {
  console.error(
    'usage: ios-configure-signing.js <pbxproj-path> <target-name> <team-id> <cert-sha1-or-identity> <profile-uuid>',
  );
  process.exit(2);
}

const unquote = value => String(value || '').replace(/^"|"$/g, '');
const quote = value => `"${unquote(value)}"`;

const project = xcode.project(pbxprojPath);
project.parseSync();

const nativeTargets = project.pbxNativeTargetSection() || {};
const targetUuid = Object.keys(nativeTargets).find(
  key => !key.endsWith('_comment') && unquote(nativeTargets[key]?.name) === targetName,
);
if (!targetUuid) {
  console.error(`ios-configure-signing: native target ${JSON.stringify(targetName)} not found in ${pbxprojPath}`);
  process.exit(1);
}

const cfgListId = nativeTargets[targetUuid].buildConfigurationList;
const cfgLists = project.hash.project.objects.XCConfigurationList || {};
const cfgList = cfgLists[cfgListId];
if (!cfgList || !Array.isArray(cfgList.buildConfigurations)) {
  console.error(`ios-configure-signing: missing buildConfigurationList ${cfgListId} for target ${targetName}`);
  process.exit(1);
}

const buildConfigs = project.pbxXCBuildConfigurationSection() || {};
let updatedRelease = 0;
for (const ref of cfgList.buildConfigurations) {
  const cfg = buildConfigs[ref.value];
  if (!cfg || unquote(cfg.name) !== 'Release') continue;
  cfg.buildSettings = cfg.buildSettings || {};
  cfg.buildSettings.CODE_SIGN_STYLE = 'Manual';
  cfg.buildSettings.DEVELOPMENT_TEAM = teamId;
  cfg.buildSettings.CODE_SIGN_IDENTITY = quote(identity);
  cfg.buildSettings['"CODE_SIGN_IDENTITY[sdk=iphoneos*]"'] = quote(identity);
  cfg.buildSettings.PROVISIONING_PROFILE_SPECIFIER = quote(profileUuid);
  delete cfg.buildSettings.PROVISIONING_PROFILE;
  updatedRelease += 1;
}

if (updatedRelease === 0) {
  console.error(`ios-configure-signing: no Release configuration found for target ${targetName}`);
  process.exit(1);
}

const pbxProjects = project.pbxProjectSection() || {};
const rootProject = pbxProjects[project.getFirstProject().uuid];
if (rootProject) {
  rootProject.attributes = rootProject.attributes || {};
  rootProject.attributes.TargetAttributes = rootProject.attributes.TargetAttributes || {};
  rootProject.attributes.TargetAttributes[targetUuid] = {
    ...(rootProject.attributes.TargetAttributes[targetUuid] || {}),
    ProvisioningStyle: 'Manual',
    DevelopmentTeam: teamId,
  };
}

fs.writeFileSync(pbxprojPath, project.writeSync(), 'utf8');
console.log(
  `Configured manual Release signing for target ${targetName} (team=${teamId}, profile=${profileUuid}, configurations=${updatedRelease})`,
);
