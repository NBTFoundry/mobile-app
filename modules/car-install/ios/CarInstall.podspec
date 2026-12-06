# SPDX-License-Identifier: MPL-2.0
Pod::Spec.new do |s|
  s.name           = 'CarInstall'
  s.version        = '0.1.0'
  s.summary        = 'NBT Manager: the iOS side of modules/car-install'
  s.license        = 'MPL-2.0'
  s.author         = 'NBT Foundry'
  s.homepage       = 'https://github.com/NBTFoundry'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'Network', 'Security'
  s.source_files   = '**/*.swift'
  s.resource_bundles = { 'CarInstallResources' => ['Resources/*'] }
  s.vendored_frameworks = 'generated/nbt_installerFFI.xcframework'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
end
