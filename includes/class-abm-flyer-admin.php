<?php
/**
 * A WordPress editor workflow for date-effective recurring flyers.
 *
 * @package ArkonBarManager
 */
defined( 'ABSPATH' ) || exit;

class ABM_Flyer_Admin {
	const SLUG = 'abm-scheduled-flyer';

	public static function init() {
		add_action( 'admin_menu', array( self::class, 'menu' ) );
		add_filter( 'post_row_actions', array( self::class, 'row_action' ), 10, 2 );
	}

	private static function url( $id = 0 ) {
		return add_query_arg( array( 'post_type' => ABM_POST_TYPE, 'page' => self::SLUG, 'event_id' => $id ), admin_url( 'edit.php' ) );
	}

	public static function menu() {
		add_submenu_page( 'edit.php?post_type=' . ABM_POST_TYPE, __( 'Schedule a Flyer', 'arkon-bar-manager' ), __( 'Schedule a Flyer', 'arkon-bar-manager' ), 'manage_options', self::SLUG, array( self::class, 'render' ) );
	}

	private static function authorized() {
		return current_user_can( 'manage_options' ) && ! ABM_Agent_API::is_agent();
	}

	public static function row_action( $actions, $post ) {
		if ( ABM_POST_TYPE === $post->post_type && 'publish' === $post->post_status && self::authorized() && current_user_can( 'edit_post', $post->ID ) && '' !== ABM_Occurrences::get_rule( $post->ID )['type'] ) {
			$actions[ self::SLUG ] = '<a href="' . esc_url( self::url( $post->ID ) ) . '">' . esc_html__( 'Schedule a Flyer', 'arkon-bar-manager' ) . '</a>';
		}
		return $actions;
	}

	private static function input( $source, $key ) {
		return isset( $source[ $key ] ) && is_string( $source[ $key ] ) ? wp_unslash( $source[ $key ] ) : '';
	}

	/**
	 * Used by both the preview and apply stages. Holds remain in force.
	 *
	 * @return array|WP_Error
	 */
	public static function run( $id, $date, $media, $fingerprint, $preview ) {
		if ( ! self::authorized() || ! current_user_can( 'edit_post', $id ) ) {
			return new WP_Error( 'abm_flyer_forbidden', __( 'You cannot schedule artwork for this event.', 'arkon-bar-manager' ) );
		}
		return ABM_Agent_Ops::run(
			'flyer_changeover',
			array( 'id' => $id, 'from_date' => $date, 'media_id' => $media ),
			array( 'event_fingerprint' => $fingerprint, 'dry_run' => $preview )
		);
	}

	public static function render() {
		if ( ! self::authorized() ) {
			wp_die( esc_html__( 'You cannot schedule event artwork.', 'arkon-bar-manager' ), '', array( 'response' => 403 ) );
		}
		$id = absint( self::input( $_GET, 'event_id' ) );
		echo '<div class="wrap"><h1>' . esc_html__( 'Schedule a Flyer', 'arkon-bar-manager' ) . '</h1>';
		if ( ! $id ) {
			?>
			<p><?php esc_html_e( 'Choose Schedule a Flyer under a published recurring event in the Events list, or enter its post ID.', 'arkon-bar-manager' ); ?></p>
			<form method="get" action="<?php echo esc_url( admin_url( 'edit.php' ) ); ?>">
				<input type="hidden" name="post_type" value="<?php echo esc_attr( ABM_POST_TYPE ); ?>">
				<input type="hidden" name="page" value="<?php echo esc_attr( self::SLUG ); ?>">
				<label for="abm-flyer-event-id"><?php esc_html_e( 'Event post ID', 'arkon-bar-manager' ); ?></label>
				<input id="abm-flyer-event-id" name="event_id" type="number" min="1" required>
				<?php submit_button( __( 'Open event', 'arkon-bar-manager' ) ); ?>
			</form></div>
			<?php
			return;
		}
		$event = ABM_Agent_Ops::event( $id );
		if ( ! current_user_can( 'edit_post', $id ) || is_wp_error( $event ) || 'publish' !== $event['status'] || '' === $event['rule']['type'] || $event['occurrences']['locked'] ) {
			echo '<p>' . esc_html__( 'Choose a published, unlocked recurring event you can edit.', 'arkon-bar-manager' ) . '</p></div>';
			return;
		}
		echo '<h2>' . esc_html( $event['title'] ) . '</h2>';
		$date = '';
		$media = '';
		$preview_ready = false;
		if ( 'POST' === ( $_SERVER['REQUEST_METHOD'] ?? '' ) ) {
			check_admin_referer( self::SLUG . '_' . $id );
			$date  = self::input( $_POST, 'from_date' );
			$media = self::input( $_POST, 'media_id' );
			$stage = self::input( $_POST, 'stage' );
			$expected = self::input( $_POST, 'fingerprint' );
			if ( in_array( $stage, array( 'preview', 'apply' ), true ) && preg_match( '/^(0|[1-9][0-9]{0,9})$/D', $media ) && preg_match( '/^[a-f0-9]{64}$/D', $expected ) && ( 'preview' === $stage || wp_verify_nonce( self::input( $_POST, 'review' ), self::review_key( $id, $date, $media, $expected ) ) ) ) {
				$result = self::run( $id, $date, (int) $media, $expected, 'preview' === $stage );
				if ( is_wp_error( $result ) ) {
					echo '<div class="notice notice-error"><p>' . esc_html( $result->get_error_message() ) . '</p></div>';
				} elseif ( ABM_Change_Classifier::APPLIED !== $result['outcome'] ) {
					echo '<div class="notice notice-warning"><p>' . esc_html( implode( ' ', $result['reasons'] ) ) . '</p></div>';
				} elseif ( 'apply' === $stage ) {
					echo '<div class="notice notice-success"><p>' . esc_html__( 'Flyer change saved. Earlier dates were not changed.', 'arkon-bar-manager' ) . '</p></div>';
					$event = $result['event'];
				} else {
					$preview_ready = true;
				}
			} else {
				echo '<div class="notice notice-error"><p>' . esc_html__( 'Enter the attachment ID and preview the exact change before applying.', 'arkon-bar-manager' ) . '</p></div>';
			}
		}
		?>
		<p><?php esc_html_e( 'Applies the new artwork to the selected occurrence and following dates, until a later artwork change. Earlier dates, times, and recurrence stay unchanged.', 'arkon-bar-manager' ); ?></p>
		<?php if ( $event['flyer_changeovers'] ) : ?>
			<ul>
				<?php foreach ( $event['flyer_changeovers'] as $from => $attachment ) : ?>
					<li><?php echo esc_html( $from . ' — #' . $attachment ); ?></li>
				<?php endforeach; ?>
			</ul>
		<?php endif; ?>
		<form method="post" action="<?php echo esc_url( self::url( $id ) ); ?>">
			<?php wp_nonce_field( self::SLUG . '_' . $id ); ?>
			<input type="hidden" name="fingerprint" value="<?php echo esc_attr( $event['fingerprint'] ); ?>">
			<?php if ( $preview_ready ) : ?>
				<p><strong><?php echo esc_html( $date . ' — ' . ( '0' === $media ? __( 'Remove this date’s flyer change', 'arkon-bar-manager' ) : '#' . $media ) ); ?></strong></p>
				<?php if ( (int) $media ) { echo wp_get_attachment_image( (int) $media, 'medium' ); } ?>
				<input type="hidden" name="stage" value="apply">
				<input type="hidden" name="from_date" value="<?php echo esc_attr( $date ); ?>">
				<input type="hidden" name="media_id" value="<?php echo esc_attr( $media ); ?>">
				<?php wp_nonce_field( self::review_key( $id, $date, $media, $event['fingerprint'] ), 'review', false ); ?>
				<?php submit_button( __( 'Save scheduled flyer', 'arkon-bar-manager' ) ); ?>
				<p><a href="<?php echo esc_url( self::url( $id ) ); ?>"><?php esc_html_e( 'Cancel preview', 'arkon-bar-manager' ); ?></a></p>
			<?php else : ?>
				<input type="hidden" name="stage" value="preview">
				<p><label for="abm-flyer-from"><?php esc_html_e( 'First occurrence with new artwork', 'arkon-bar-manager' ); ?></label>
				<input id="abm-flyer-from" name="from_date" type="date" value="<?php echo esc_attr( $date ); ?>" required></p>
				<p><label for="abm-flyer-media"><?php esc_html_e( 'Media Library attachment ID (0 to remove this date’s change)', 'arkon-bar-manager' ); ?></label>
				<input id="abm-flyer-media" name="media_id" type="number" min="0" value="<?php echo esc_attr( $media ); ?>" required></p>
				<?php submit_button( __( 'Preview scheduled flyer', 'arkon-bar-manager' ) ); ?>
			<?php endif; ?>
		</form></div>
		<?php
	}

	private static function review_key( $id, $date, $media, $fingerprint ) {
		return self::SLUG . '_review_' . hash( 'sha256', wp_json_encode( array( $id, $date, $media, $fingerprint ) ) );
	}
}
