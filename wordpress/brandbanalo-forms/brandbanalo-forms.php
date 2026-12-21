<?php
/**
 * Plugin Name: BrandBanalo CRM Forms
 * Description: Routes selected Contact Form 7 and Elementor Pro enquiries to a client's CRM.
 * Version: 1.0.0
 * Requires PHP: 7.4
 */
defined('ABSPATH') || exit;

function bbcrm_parse_rules($text) {
    $map = array();
    foreach (preg_split('/\R/', trim($text)) as $line) {
        if (trim($line) === '') continue;
        $parts = array_map('trim', explode('|', $line));
        if (count($parts) !== 4) return false;
        list($provider, $local, $id, $allowed) = $parts;
        $key = $provider . '|' . $local;
        if (!in_array($provider, array('cf7','elementor'), true) || $local === '' ||
            !preg_match('/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i', $id)
            || isset($map[$key])) return false;
        $names = array_filter(array_map('trim', explode(',', $allowed)), 'strlen');
        if (empty($names)) return false;
        $map[$key] = array(strtolower($id), $names);
    }
    return $map;
}

add_action('admin_menu', function () {
    add_options_page('BrandBanalo CRM', 'BrandBanalo CRM', 'manage_options', 'bbcrm-routes', 'bbcrm_settings');
});

function bbcrm_settings() {
    if (!current_user_can('manage_options')) return;
    if (isset($_POST['bbcrm_rules']) && is_string($_POST['bbcrm_rules'])) {
        check_admin_referer('bbcrm_routes_save');
        $raw = sanitize_textarea_field(wp_unslash($_POST['bbcrm_rules']));
        if (bbcrm_parse_rules($raw) === false) {
            echo '<div class="notice notice-error"><p>Check each row. Each website form needs one route, a valid CRM form ID and a field list. Previous settings kept.</p></div>';
        } else {
            update_option('bbcrm_rules', $raw, false);
            echo '<div class="notice notice-success"><p>Routes saved.</p></div>';
        }
    }
    echo '<div class="wrap"><h1>BrandBanalo CRM</h1>';
    if (!defined('BBCRM_API_BASE') || !defined('BBCRM_CLIENT_KEY')) {
        echo '<p>Set BBCRM_API_BASE and BBCRM_CLIENT_KEY in wp-config.php before testing.</p>';
    }
    echo '<p>Enter one route per line. Use a numeric CF7 post ID or the exact Elementor form name. Only listed fields are sent.</p>';
    echo '<pre>cf7 | 123 | CRM-FORM-UUID | your-name,your-phone,product,city,utm_source,gclid,fbclid<br>elementor | Dealer Enquiry | CRM-FORM-UUID | name,email,phone,region</pre>';
    echo '<form method="post">';
    wp_nonce_field('bbcrm_routes_save');
    echo '<textarea name="bbcrm_rules" class="large-text code" rows="9">' . esc_textarea(get_option('bbcrm_rules', '')) . '</textarea>';
    submit_button('Save routes');
    echo '</form><p>Last delivery attempt: ' . esc_html(get_option('bbcrm_result', 'No deliveries yet')) . '</p></div>';
}

function bbcrm_route($provider, $local, $values) {
    $rules = bbcrm_parse_rules(get_option('bbcrm_rules', ''));
    $key = $provider . '|' . $local;
    if (!$rules || empty($rules[$key]) || !is_array($values)) return;
    list($form, $names) = $rules[$key];
    $fields = array();
    foreach ($names as $name) {
        if (!isset($values[$name]) || preg_match('/password|token|captcha|nonce|api[_-]?key/i', $name)) continue;
        $v = $values[$name];
        if (is_scalar($v)) $fields[$name] = sanitize_textarea_field((string)$v);
        if (is_array($v)) $fields[$name] = array_values(array_map('sanitize_text_field', array_filter($v, 'is_scalar')));
    }
    if (empty($fields)) {
        update_option('bbcrm_result', 'No matching fields. Check the field list.', false);
        return;
    }
    bbcrm_deliver($form, wp_generate_uuid4(), $fields, 0);
}

function bbcrm_deliver($form, $submission, $fields, $attempt) {
    if (!defined('BBCRM_API_BASE') || !defined('BBCRM_CLIENT_KEY') || !BBCRM_CLIENT_KEY ||
        wp_parse_url(BBCRM_API_BASE, PHP_URL_SCHEME) !== 'https') {
        update_option('bbcrm_result', 'Check the HTTPS API URL and client key.', false);
        return;
    }
    $url = rtrim(BBCRM_API_BASE, '/') . '/webhooks/forms/' . rawurlencode($form);
    $response = wp_safe_remote_post($url, array(
        'timeout' => 8, 'redirection' => 0, 'sslverify' => true,
        'headers' => array('Content-Type'=>'application/json', 'X-CRM-Key'=>BBCRM_CLIENT_KEY),
        'body' => wp_json_encode(array('submission_id'=>$submission, 'fields'=>(object)$fields)),
    ));
    $status = is_wp_error($response) ? 0 : (int)wp_remote_retrieve_response_code($response);
    $result = gmdate('Y-m-d H:i:s') . ' UTC · ' . $form . ' · ' . ($status ? 'HTTP ' . $status : 'network error');
    if (($status === 0 || $status === 429 || $status >= 500) && $attempt < 3) {
        $queued = wp_schedule_single_event(time() + 60 * (1 << $attempt), 'bbcrm_retry', array($form, $submission, $fields, $attempt+1));
        $result .= $queued ? ' · retry scheduled' : ' · check WP-Cron';
    }
    update_option('bbcrm_result', $result, false);
}

add_action('bbcrm_retry', 'bbcrm_deliver', 10, 4);
add_action('wpcf7_mail_sent', function ($form) {
    $submission = WPCF7_Submission::get_instance();
    if ($submission) bbcrm_route('cf7', (string)$form->id(), $submission->get_posted_data());
});
add_action('elementor_pro/forms/new_record', function ($record, $handler) {
    $fields = array();
    foreach ($record->get('fields') as $id => $field) {
        if (in_array($field['type'] ?? '', array('upload', 'password', 'recaptcha', 'recaptcha_v3'), true)) continue;
        $fields[$id] = $field['value'] ?? '';
    }
    bbcrm_route('elementor', $record->get_form_settings('form_name'), $fields);
}, 10, 2);
