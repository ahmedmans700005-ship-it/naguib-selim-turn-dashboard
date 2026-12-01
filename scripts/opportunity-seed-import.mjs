const worker=process.env.OPPORTUNITY_WORKER_URL||"https://naguib-selim-turn-dashboard.ahmed-mans-700005.workers.dev";
const token=process.env.OPPORTUNITY_INGEST_TOKEN||"";
if(!token) throw new Error("Missing OPPORTUNITY_INGEST_TOKEN");
const items=[
 {platform:"Facebook",sourceUrl:"https://www.facebook.com/groups/392107259862128/posts/1196884086051104/",title:"كنت محتاج صنايعي ستائر يكون شغال في السادات",details:"طلب مستهلك لفني ستائر؛ منشور في مجموعة ملتقى أهالي مدينة السادات",category:"b2c",location:"مدينة السادات، المنوفية، مصر",publishedAt:"2026-11-29T09:47:00+02:00",evidence:"تم فتح المنشور العام والتحقق من النص والتاريخ؛ المدينة مستدل عليها من اسم المجموعة",confidence:"verified_public_post"},
 {platform:"Facebook",sourceUrl:"https://www.facebook.com/groups/2090581227909685/posts/4110541625913625/",title:"حد يعرف منجد شاطر ينجد انتريه",details:"طلب مستهلك لترشيح منجد لتنجيد انتريه؛ منشور في مجموعة حلوان و15 مايو",category:"b2c",location:"حلوان / 15 مايو، القاهرة، مصر",publishedAt:"2026-11-29T14:50:00+02:00",evidence:"تم التحقق من نص المنشور وتاريخه؛ النطاق الجغرافي مستدل عليه من اسم المجموعة",confidence:"verified_public_post"},
 {platform:"Facebook",sourceUrl:"https://www.facebook.com/groups/688751681738964/posts/2220249068589210/",title:"طلب فني ستائر في دنديط؛ العميل سيوفر الخامات والقماش",details:"طلب مستهلك لخدمة تركيب/تنفيذ ستائر؛ المنشور مكرر في مجموعة أخرى ويحتسب فرصة واحدة",category:"b2c",location:"دنديط، مركز ميت غمر، الدقهلية، مصر",publishedAt:"2026-11-30T07:56:00+02:00",evidence:"تم التحقق من نص المنشور وتاريخه؛ المكان مذكور في سياق المجموعة/المنشور",confidence:"verified_public_post"}
];
const response=await fetch(worker+"/api/opportunities/internal-import",{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json",origin:new URL(worker).origin},body:JSON.stringify({items,distribute:true})});
const result=await response.json().catch(()=>({}));
if(!response.ok||!result.ok) throw new Error("Seed import failed: HTTP "+response.status+" "+JSON.stringify(result));
console.log(JSON.stringify({seedCandidates:items.length,...result}));
