# Adds the quick-entry widget to the Xcode project (run once, on a Mac):
#
#   gem install xcodeproj          # comes with CocoaPods
#   ruby apps/mobile/ios/scripts/add-quick-entry-widget.rb
#
# It adds to App.xcodeproj, idempotently:
#   - App target: QuickEntry/*.swift, Shared/QuickEntryCore.swift, App.entitlements
#   - a "QuickEntryWidget" WidgetKit extension target (iOS 16+) with QuickEntryWidget/*.swift,
#     Shared/QuickEntryCore.swift, its Info.plist and entitlements, embedded in the app.
# Then in Xcode set your Team on both targets (Signing & Capabilities); the App Group
# "group.app.mali.finance" and the Keychain group come from the entitlements files.
require 'xcodeproj'

root = File.expand_path('../App', __dir__)
project = Xcodeproj::Project.open(File.join(root, 'App.xcodeproj'))
app = project.targets.find { |t| t.name == 'App' } or abort('App target not found')
bundle_id = app.build_configurations.first.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] || 'app.mali.finance'

def group_for(project, path)
  project.main_group.find_subpath(path, true).tap { |g| g.set_source_tree('<group>'); g.set_path(path.split('/').last) if g.path.nil? }
end

def add_sources(target, group, files)
  files.each do |f|
    ref = group.files.find { |r| r.path == File.basename(f) } || group.new_reference(File.basename(f))
    target.source_build_phase.add_file_reference(ref, true)
  end
end

# ---- App target
app_group = project.main_group.find_subpath('App', false) or abort('App group not found')
qe_group = app_group.find_subpath('QuickEntry', true)
qe_group.set_source_tree('<group>')
qe_group.set_path('QuickEntry')
add_sources(app, qe_group, Dir[File.join(root, 'App', 'QuickEntry', '*.swift')])
shared = project.main_group.find_subpath('Shared', true)
shared.set_source_tree('<group>')
shared.set_path('Shared')
core = shared.files.find { |r| r.path == 'QuickEntryCore.swift' } || shared.new_reference('QuickEntryCore.swift')
app.source_build_phase.add_file_reference(core, true)
app_group.files.find { |r| r.path == 'App.entitlements' } || app_group.new_reference('App.entitlements')
app.build_configurations.each { |c| c.build_settings['CODE_SIGN_ENTITLEMENTS'] = 'App/App.entitlements' }

# ---- Widget extension
widget = project.targets.find { |t| t.name == 'QuickEntryWidget' }
unless widget
  widget = project.new_target(:app_extension, 'QuickEntryWidget', :ios, '16.0')
  widget.build_configurations.each do |c|
    s = c.build_settings
    s['PRODUCT_BUNDLE_IDENTIFIER'] = "#{bundle_id}.widget"
    s['INFOPLIST_FILE'] = 'QuickEntryWidget/Info.plist'
    s['CODE_SIGN_ENTITLEMENTS'] = 'QuickEntryWidget/QuickEntryWidget.entitlements'
    s['SWIFT_VERSION'] = '5.0'
    s['TARGETED_DEVICE_FAMILY'] = '1,2'
    s['SKIP_INSTALL'] = 'YES'
    s['LD_RUNPATH_SEARCH_PATHS'] = ['$(inherited)', '@executable_path/Frameworks', '@executable_path/../../Frameworks']
    s['MARKETING_VERSION'] = app.build_configurations.first.build_settings['MARKETING_VERSION'] || '1.0'
    s['CURRENT_PROJECT_VERSION'] = app.build_configurations.first.build_settings['CURRENT_PROJECT_VERSION'] || '1'
  end
  %w[WidgetKit SwiftUI].each { |fw| widget.add_system_framework(fw) }
  app.add_dependency(widget)
  embed = app.copy_files_build_phases.find { |p| p.name == 'Embed Foundation Extensions' } || app.new_copy_files_build_phase('Embed Foundation Extensions')
  embed.symbol_dst_subfolder_spec = :plug_ins
  embed.add_file_reference(widget.product_reference, true).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
end
w_group = project.main_group.find_subpath('QuickEntryWidget', true)
w_group.set_source_tree('<group>')
w_group.set_path('QuickEntryWidget')
%w[Info.plist QuickEntryWidget.entitlements].each { |f| w_group.files.find { |r| r.path == f } || w_group.new_reference(f) }
add_sources(widget, w_group, Dir[File.join(root, 'QuickEntryWidget', '*.swift')])
widget.source_build_phase.add_file_reference(core, true)

project.save
puts 'QuickEntryWidget target and quick-entry sources added. Set your Team on both targets in Xcode, then build.'
