require 'date'
require 'yaml'

Dir.chdir(ARGV.fetch(0)) do
  exempt_file = '_data/image_exempt.yml'
  exemptions = File.file?(exempt_file) ? YAML.safe_load_file(exempt_file) || {} : {}
  placeholders = %w[/assets/img/brand/logo-full.png /assets/img/og-default.png]
  failures = Dir.glob('_posts/**/*.{md,markdown,html}').filter_map do |path|
    next if exemptions.key?(path)

    front_matter = File.read(path, encoding: 'UTF-8')[/\A(?:\uFEFF)?---\s*\n(.*?)^---\s*$/m, 1]
    next unless front_matter

    post = YAML.safe_load(front_matter, permitted_classes: [Date, Time]) || {}
    next unless post['category_label'] == 'News'

    image = post['image']
    valid = image.is_a?(String) && image.start_with?('/assets/img/') &&
      !placeholders.include?(image) && !image.split('/').include?('..') &&
      File.file?(image.delete_prefix('/'))
    path unless valid
  end

  failures.each { |path| warn "#{path} needs a real image." }
  abort "#{failures.size} News posts need a real image." unless failures.empty?
  puts 'News images passed.'
end
