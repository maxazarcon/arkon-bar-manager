<?php
/** Standalone REST contract check. No WordPress instance, credentials or network. */
define( 'ABSPATH', __DIR__ );
function __( $text, $domain = '' ) { return $text; }
function rest_sanitize_boolean( $value ) { return (bool) $value; }
function rest_is_boolean( $value ) { return is_bool( $value ); }
function is_wp_error( $value ) { return $value instanceof WP_Error; }
final class WP_Error {
	public function __construct( public $code, public $message, public $data ) {}
}
final class WP_REST_Response {
	public function __construct( public $data, public $status ) {}
}
final class Request extends ArrayObject {
	public function get_url_params() { return array( 'id' => 24 ); }
	public function has_param( $key ) { return array_key_exists( $key, $this->getArrayCopy() ); }
	public function get_param( $key ) { return $this[ $key ] ?? null; }
	public function get_json_params() { return $this->getArrayCopy(); }
}
final class ABM_Agent_Ops {
	public static $last = null;
	public static function run( $op, array $params, array $options ) {
		self::$last = array( $op, $params, $options );
		return array( 'outcome' => 'set_status' === $op ? 'approval_required' : 'applied', 'details' => array( 'dry_run' => $options['dry_run'] ) );
	}
}
require dirname( __DIR__ ) . '/includes/class-abm-change-classifier.php';
require dirname( __DIR__ ) . '/includes/class-abm-agent-api.php';

function check( $condition, $label ) {
	if ( ! $condition ) {
		throw new RuntimeException( $label );
	}
}
$api = ( new ReflectionClass( ABM_Agent_API::class ) )->newInstanceWithoutConstructor();
$fingerprint = str_repeat( 'a', 64 );
$identity = array( 'id' => 24, 'fingerprint' => $fingerprint );
$out = $api->reschedule_checked( new Request( $identity + array( 'date' => '2027-01-28', 'end_time' => '23:00', 'dry_run' => true ) ) );
check( 200 === $out->status, 'move dry run status' );
check( array(
	'update',
	array( 'date' => '2027-01-28', 'end_time' => '23:00', 'id' => 24 ),
	array( 'event_fingerprint' => $fingerprint, 'published_one_off' => true, 'dry_run' => true ),
) === ABM_Agent_Ops::$last, 'move must pass fingerprint and live one-off guard to the same operation' );
$out = $api->unpublish_checked( new Request( $identity ) );
check( 202 === $out->status, 'hold is HTTP 202, never reported as applied' );
check( array(
	'set_status',
	array( 'id' => 24, 'status' => 'draft' ),
	array( 'event_fingerprint' => $fingerprint, 'published_one_off' => true, 'dry_run' => false ),
) === ABM_Agent_Ops::$last, 'unpublish can only return to draft through guarded operations' );
$out = $api->flyer_changeover_checked( new Request( $identity + array( 'from_date' => '2027-01-01', 'media_id' => 2292, 'dry_run' => true ) ) );
check( 200 === $out->status, 'flyer changeover dry run status' );
check( array(
	'flyer_changeover',
	array( 'from_date' => '2027-01-01', 'media_id' => 2292, 'id' => 24 ),
	array( 'event_fingerprint' => $fingerprint, 'published_one_off' => false, 'dry_run' => true ),
) === ABM_Agent_Ops::$last, 'only effective date and attachment are written' );
ABM_Agent_Ops::$last = null;
check( 'abm_invalid_fingerprint' === $api->unpublish_checked( new Request( array( 'id' => 24 ) ) )->code, 'fingerprint is mandatory' );
check( 'abm_invalid_field' === $api->unpublish_checked( new Request( $identity + array( 'status' => 'trash' ) ) )->code, 'arbitrary status rejected' );
check( 'abm_invalid_field' === $api->reschedule_checked( new Request( $identity ) )->code, 'new date mandatory' );
check( 'abm_invalid_field' === $api->reschedule_checked( new Request( $identity + array( 'date' => '2027-01-28', 'rule' => array() ) ) )->code, 'recurrence changes rejected' );
check( 'abm_invalid_id' === $api->unpublish_checked( new Request( array( 'id' => 25 ) + $identity ) )->code, 'route cannot be overridden' );
check( 'abm_invalid_dry_run' === $api->unpublish_checked( new Request( $identity + array( 'dry_run' => null ) ) )->code, 'invalid preview flag fails closed' );
check( null === ABM_Agent_Ops::$last, 'invalid requests never dispatch a write' );

$before = array( 'exists' => true, 'status' => 'publish', 'title' => 'Test event', 'dates' => array( '2027-01-18' ) );
$after = array_replace( $before, array( 'dates' => array( '2027-01-28' ) ) );
$ctx = array( 'op' => 'update', 'today' => '2026-12-01', 'others' => array(), 'dates_meta_changed' => true );
$res = ABM_Change_Classifier::classify( $before, $after, $ctx );
check( 'applied' === $res['outcome'] && array( '2027-01-18' ) === $res['removed'] && array( '2027-01-28' ) === $res['added'], 'one-off move replaces exactly one occurrence' );
$res = ABM_Change_Classifier::classify( $before, array_replace( $before, array( 'status' => 'draft' ) ), array_replace( $ctx, array( 'op' => 'set_status' ) ) );
check( 'approval_required' === $res['outcome'], 'live cancellation still holds for owner' );
$draft = array_replace( $before, array( 'status' => 'draft' ) );
$scoped = array( 'op' => 'set_status', 'today' => '2026-12-01', 'checked_unpublish' => true );
$res = ABM_Change_Classifier::classify( $before, $draft, $scoped );
check( 'applied' === $res['outcome'] && $before['dates'] === $res['removed'] && ! $res['added'], 'delegated cancellation takes one date off the calendar' );
foreach ( array(
	array( 'series' => true ),
	array( 'locked' => true ),
	array( 'op' => 'trash' ),
	array( 'op' => 'update' ),
	array( 'today' => '2027-01-19' ),
) as $extra ) {
	check( 'approval_required' === ABM_Change_Classifier::classify( $before, $draft, $extra + $scoped )['outcome'], 'other operations remain protected' );
}
foreach ( array( array(), array( '2027-01-18', '2027-01-19' ) ) as $dates ) {
	check( 'approval_required' === ABM_Change_Classifier::classify( array( 'dates' => $dates ) + $before, array( 'dates' => $dates ) + $draft, $scoped )['outcome'], 'exactly one date required' );
}
check( 'approval_required' === ABM_Change_Classifier::classify( $before, array( 'status' => 'private' ) + $draft, $scoped )['outcome'], 'only draft target allowed' );
check( 'approval_required' === ABM_Change_Classifier::classify( array( 'status' => 'future' ) + $before, $draft, $scoped )['outcome'], 'scheduled posts remain protected' );
echo "Calendar contract checks passed.\n";
