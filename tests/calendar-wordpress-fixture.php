<?php
ini_set('display_errors', '1'); error_reporting(E_ALL);
require '/wordpress/wp-load.php';
if ( ! in_array( wp_parse_url( home_url(), PHP_URL_HOST ), array( 'localhost', '127.0.0.1' ), true ) ) {
 throw new RuntimeException( 'This fixture must only run in a disposable local WordPress Playground.' );
}
wp_set_current_user(1);
require_once ABSPATH.'wp-admin/includes/plugin.php';
$res = activate_plugin('arkon-bar-manager/arkon-bar-manager.php');
if (is_wp_error($res)) throw new Exception($res->get_error_message());
abm_init_plugin();
function ck($condition,$msg){if(!$condition)throw new Exception($msg);}
function req($method,$path,$body=[]){
 $r=new WP_REST_Request($method,'/abm/v1'.$path);
 $r->set_header('Content-Type','application/json');
 $r->set_body(wp_json_encode($body));
 $s=rest_do_request($r);
 return [$s->get_status(),$s->get_data()];
}
function result($response,$status,$tag){ck($response[0]===$status,$tag.': '.wp_json_encode($response));return $response[1];}
function dateAt($days){return (new DateTimeImmutable(current_time('Y-m-d')))->modify("+$days day")->format('Y-m-d');}
function draft($name,$date,$extra=[]){
 return result(req('POST','/events',['title'=>$name,'date'=>$date,'start_time'=>'21:00','end_time'=>'23:00']+$extra),201,'create')['event'];
}
function publishEvent($e){return result(req('POST','/events/'.$e['id'].'/publish-reviewed',['fingerprint'=>$e['fingerprint']]),200,'publish')['event'];}
$agent=wp_insert_user(['user_login'=>'fixture_event_agent','user_pass'=>wp_generate_password(),'role'=>'abm_agent']);
ck(!is_wp_error($agent),'agent role created');
$a=publishEvent(draft('Example reschedule',dateAt(14)));
$b=publishEvent(draft('Example cancellation',dateAt(17)));
$c=publishEvent(draft('Example series',dateAt(8),['rule'=>['type'=>'weekly','interval'=>1,'count'=>4]]));
$old=wp_insert_attachment(['post_title'=>'December fixture','post_mime_type'=>'image/png','guid'=>'http://example.org/wp-content/uploads/old.png'],'/wordpress/wp-content/uploads/old.png');
$new=wp_insert_attachment(['post_title'=>'January fixture','post_mime_type'=>'image/png','guid'=>'http://example.org/wp-content/uploads/new.png'],'/wordpress/wp-content/uploads/new.png');
update_post_meta($c['id'],'abm_flyer_url','http://example.org/wp-content/uploads/old.png');
wp_set_current_user($agent);
$c=result(req('GET','/events/'.$c['id']),200,'series read');
$move='/events/'.$a['id'].'/reschedule-checked';
$cancel='/events/'.$b['id'].'/unpublish-checked';
$fly='/events/'.$c['id'].'/flyer-changeover-checked';
$r=result(req('POST',$move,['fingerprint'=>$a['fingerprint'],'date'=>dateAt(22),'start_time'=>'20:00','dry_run'=>true]),200,'move dry run');
ck($r['details']['dry_run'] && $r['removed']===[dateAt(14)] && $r['added']===[dateAt(22)],'projected dates');
result(req('POST',$move,['fingerprint'=>str_repeat('f',64),'date'=>dateAt(22)]),409,'stale fingerprint');
$m=result(req('POST',$move,['fingerprint'=>$a['fingerprint'],'date'=>dateAt(22),'start_time'=>'20:00']),200,'real move');
ck($m['event']['id']===$a['id'] && $m['event']['occurrences']['dates']===[dateAt(22)],'same record new date');
$u=result(req('POST',$cancel,['fingerprint'=>$b['fingerprint']]),202,'request cancel');
ck(get_post_status($b['id'])==='publish' && $u['change_id']>0,'still published until review');
$o=result(req('POST',$fly,['fingerprint'=>$c['fingerprint'],'from_date'=>dateAt(15),'media_id'=>$new]),200,'changeover');
ck($o['outcome']==='applied' && $o['event']['occurrences']['dates']===$c['occurrences']['dates'],'dates preserved');
ck(str_contains(abm_occurrence_flyer_url($c['id'], dateAt(8)),'old.png'),'earlier flyer unchanged');
ck(str_contains(abm_occurrence_flyer_url($c['id'], dateAt(15)),'new.png'),'future flyer changed');
$row = (object) array( 'id' => 1, 'post_id' => $c['id'], 'occur_date' => dateAt(8), 'start_time' => '21:00', 'end_time' => '23:00' );
ck(str_contains(ABM_Looper::build_item($row)['flyer_url'],'old.png'),'earlier site looper flyer unchanged');
$row->occur_date = dateAt(15);
$future_item = ABM_Looper::build_item($row);
ck($future_item['flyer_id'] === $new && str_contains($future_item['flyer_url'],'new.png'),'future site looper exposes correct ID and URL');
wp_set_current_user(1);
$done=ABM_Agent_Ops::approve($u['change_id'],1);
ck(!is_wp_error($done) && get_post_status($b['id'])==='draft','approval returns same post to draft');
// Automatic one-off cancellations are an administrator choice, off by default.
$settings = ABM_Admin::instance()->sanitize_settings(['agent_unpublish_one_off'=>'1']);
ck($settings['agent_unpublish_one_off']===1,'admin can enable one-off cancellations');
update_option(ABM_SETTINGS,$settings);
$one=publishEvent(draft('Automatic cancellation',dateAt(23),['media_id'=>$new,'description'=>'Keep this copy.']));
$other=publishEvent(draft('Second show',dateAt(23)));
$past=publishEvent(draft('Past show',gmdate('Y-m-d',strtotime('-7 days'))));
$path='/events/'.$one['id'].'/unpublish-checked';
$payload=['fingerprint'=>$one['fingerprint']];
wp_set_current_user(0);
result(req('POST',$path,$payload),401,'no anonymous cancellation');
wp_set_current_user($agent);
$pending=ABM_Agent_Store::pending_count();
$log=ABM_Agent_Store::get_log(100,$one['id']);
$dry=result(req('POST',$path,$payload+['dry_run'=>true]),200,'automatic preview');
ck($dry['details']['dry_run'] && $dry['outcome']==='applied' && $dry['removed']===[dateAt(23)] && !$dry['added'],'one exact date projected');
ck(get_post_status($one['id'])==='publish' && $log===ABM_Agent_Store::get_log(100,$one['id']) && ABM_Agent_Store::pending_count()===$pending,'no preview side effects');
result(req('POST',$path,['fingerprint'=>str_repeat('a',64)]),409,'stale cancellation refused');
result(req('POST',$path,$payload+['id'=>$other['id']]),400,'no route ID override');
result(req('POST',$path,$payload+['status'=>'trash']),400,'no arbitrary status');
result(req('POST',$path,$payload+['dry_run'=>null]),400,'invalid preview flag');
result(req('POST','/events/'.$past['id'].'/unpublish-checked',['fingerprint'=>$past['fingerprint']]),409,'past date protected');
result(req('POST','/events/'.$c['id'].'/unpublish-checked',['fingerprint'=>$o['event']['fingerprint']]),409,'series protected');
$hold=result(req('POST','/events/'.$one['id'].'/status',['status'=>'draft','checked_unpublish'=>true,'dry_run'=>true]),200,'generic route');
ck($hold['outcome']==='approval_required','generic status operation still holds');
$unlisted=result(req('POST',$path,$payload),200,'automatic cancellation');
$saved=$unlisted['event'];
ck($unlisted['outcome']==='applied' && $unlisted['details']['checked_unpublish'] && !$unlisted['change_id'] && !$unlisted['approve_url'],'applied without approval queue');
ck($saved['status']==='draft' && $saved['id']===$one['id'] && $saved['fingerprint']!==$one['fingerprint'],'same post now a draft');
foreach (['title','description','date','start_time','end_time','cover','flyer','rule','occurrences'] as $k) ck($saved[$k]===$one[$k],'preserves '.$k);
ck(get_post_status($other['id'])==='publish' && get_post_status($c['id'])==='publish','other listings unchanged');
result(req('POST',$path,$payload),409,'replay refused');
result(req('POST',$path,['fingerprint'=>$saved['fingerprint']]),409,'already draft refused');
$history=ABM_Agent_Store::get_log(100,$one['id']);
ck(count($history)===count($log)+1 && $history[0]['user_id']===$agent && $history[0]['summary']['fingerprint']===$one['fingerprint'] && $history[0]['removed_upcoming']===1,'one audited change');
ck(ABM_Agent_Store::pending_count()===$pending,'no duplicate queue entry');
$back=publishEvent($saved);
ck($back['id']===$one['id'] && $back['flyer']===$one['flyer'],'recoverable on same post');
wp_set_current_user(1);
$settings=ABM_Admin::instance()->sanitize_settings([]);
ck($settings['agent_unpublish_one_off']===0,'admin can turn delegation off');
update_option(ABM_SETTINGS,$settings);
wp_set_current_user($agent);
$disabled=result(req('POST',$path,['fingerprint'=>$back['fingerprint'],'dry_run'=>true]),200,'delegation disabled');
ck($disabled['outcome']==='approval_required','normal review restored');
wp_set_current_user(1);
require_once ABSPATH.'wp-admin/includes/template.php';
$ui=publishEvent(draft('Editor flyer workflow',dateAt(8),['rule'=>['type'=>'weekly','interval'=>1,'count'=>4]]));
set_post_thumbnail($ui['id'],$old);
$ui=ABM_Agent_Ops::event($ui['id']);
$_GET=['event_id'=>(string)$ui['id']];
$_REQUEST=[];
$_SERVER['REQUEST_METHOD']='GET';
ob_start(); ABM_Flyer_Admin::render(); $form=ob_get_clean();
ck(str_contains($form,'Preview scheduled flyer'),'admin form renders');
$_SERVER['REQUEST_METHOD']='POST';
$_REQUEST=['_wpnonce'=>wp_create_nonce(ABM_Flyer_Admin::SLUG.'_'.$ui['id'])];
$_POST=['stage'=>'preview','fingerprint'=>$ui['fingerprint'],'from_date'=>dateAt(15),'media_id'=>(string)$new];
ob_start(); ABM_Flyer_Admin::render(); $preview=ob_get_clean();
ck(preg_match('/name="review" value="([a-z0-9]+)"/',$preview,$nonce)===1,'exact review nonce rendered');
ck(abm_flyer_changeovers($ui['id'])===[],'preview causes no writes');
$_POST['stage']='apply';
$_POST['review']=$nonce[1];
$_POST['from_date']=dateAt(22);
ob_start(); ABM_Flyer_Admin::render(); $rejected=ob_get_clean();
ck(abm_flyer_changeovers($ui['id'])===[] && !str_contains($rejected,'Flyer change saved.'),'changed form rejected');
$_POST['from_date']=dateAt(15);
ob_start(); ABM_Flyer_Admin::render(); $applied=ob_get_clean();
ck(str_contains($applied,'Flyer change saved.'),'success shown');
$after=ABM_Agent_Ops::event($ui['id']);
ck($ui['occurrences']===$after['occurrences'] && $ui['rule']===$after['rule'] && $ui['flyer']===$after['flyer'],'schedules and base art unchanged');
ck($after['flyer_changeovers']===[dateAt(15)=>$new],'only specified changeover written');
ob_start(); ABM_Flyer_Admin::render(); $duplicate=ob_get_clean();
ck(!str_contains($duplicate,'Flyer change saved.'),'stale post rejected');
wp_set_current_user($agent);
ck(is_wp_error(ABM_Flyer_Admin::run($ui['id'],dateAt(15),$new,$after['fingerprint'],false)),'restricted agent denied');
echo 'SLIMS_WP_INTEGRATION_OK';

