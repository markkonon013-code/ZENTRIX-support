const API = window.ZENTRIX_API_URL || "";
const token = localStorage.getItem("zentrix_access_token") || "";
const $ = (id) => document.getElementById(id);
let tickets = [], selectedTicket = null, currentUser = null;
function notify(message) { const el=$("toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),3000); }
async function request(path, options={}) {
  const headers={...(options.headers||{}), Authorization:`Bearer ${token}`};
  if(options.body && !headers["Content-Type"]) headers["Content-Type"]="application/json";
  const res=await fetch(API+path,{...options,headers}); const data=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.detail||"Ошибка запроса"); return data;
}
const statusNames={open:"Открыт",in_progress:"В работе",resolved:"Решён",closed:"Закрыт"};
const safe=(v)=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function renderQueue(){
 const term=$("ticketSearch").value.toLowerCase(), status=$("statusFilter").value;
 const filtered=tickets.filter(t=>(status==="all"||t.status===status)&&(`${t.id} ${t.subject} ${t.message}`.toLowerCase().includes(term)));
 $("queueCount").textContent=filtered.length;
 $("staffTicketList").innerHTML=filtered.length?filtered.map(t=>`<button class="staff-ticket ${selectedTicket?.id===t.id?"selected":""}" data-id="${t.id}"><span class="staff-ticket-top"><b>#${t.id} · ${safe(t.subject)}</b><span class="tag ${safe(t.status)}">${statusNames[t.status]}</span></span><small>${safe(t.message.slice(0,115))}</small><span class="ticket-meta">Приоритет: ${safe(t.priority)} · ${new Date(t.created_at).toLocaleString("ru-RU")}</span></button>`).join(""):'<p class="empty-state">Обращения не найдены.</p>';
 document.querySelectorAll(".staff-ticket").forEach(el=>el.addEventListener("click",()=>selectTicket(Number(el.dataset.id))));
}
async function loadAll(){
 const [overview, list]=await Promise.all([request("/api/admin/overview"),request("/api/tickets")]);
 $("statTotal").textContent=overview.tickets_total; $("statOpen").textContent=overview.tickets_open;
 $("statProgress").textContent=overview.tickets_in_progress; $("statUsers").textContent=overview.users_total;
 tickets=list; renderQueue();
 if(currentUser.role==="admin") await loadAdmin();
}
async function selectTicket(id){
 selectedTicket=tickets.find(t=>t.id===id); if(!selectedTicket)return; renderQueue();
 $("detailTitle").textContent=`#${id} · ${selectedTicket.subject}`;
 $("ticketStatus").value=selectedTicket.status; $("replyArea").classList.remove("hidden");
 const [messages]=await Promise.all([request(`/api/tickets/${id}/messages`)]);
 const thread=[{author_name:"Пользователь",body:selectedTicket.message,created_at:selectedTicket.created_at},...messages];
 $("ticketDetails").className="conversation";
 $("ticketDetails").innerHTML=thread.map(m=>`<article class="message-bubble"><b>${safe(m.author_name)}</b><p>${safe(m.body)}</p><small>${new Date(m.created_at).toLocaleString("ru-RU")}</small></article>`).join("");
}
async function loadAdmin(){
 $("adminUsersPanel").classList.remove("hidden"); $("auditPanel").classList.remove("hidden");
 const [users,audit]=await Promise.all([request("/api/admin/users"),request("/api/admin/audit")]);
 $("userList").innerHTML=users.map(u=>`<div class="user-row"><div><b>${safe(u.display_name)}</b><small>${safe(u.email)} · #${u.id}</small></div><select data-user-role="${u.id}"><option value="user" ${u.role==="user"?"selected":""}>Пользователь</option><option value="staff" ${u.role==="staff"?"selected":""}>Сотрудник</option><option value="admin" ${u.role==="admin"?"selected":""}>Администратор</option></select><button class="ghost-button role-save" data-user-id="${u.id}">Сохранить</button></div>`).join("");
 document.querySelectorAll(".role-save").forEach(btn=>btn.addEventListener("click",async()=>{const id=btn.dataset.userId;const role=document.querySelector(`[data-user-role="${id}"]`).value;try{await request(`/api/admin/users/${id}/role`,{method:"PATCH",body:JSON.stringify({role})});notify("Роль обновлена");await loadAdmin();}catch(e){notify(e.message);}}));
 $("auditList").innerHTML=audit.length?audit.map(a=>`<div class="audit-row"><b>${safe(a.action)}</b><span>${safe(a.actor)} · ${safe(a.target_type)} #${a.target_id}</span><small>${safe(a.details)} · ${new Date(a.created_at).toLocaleString("ru-RU")}</small></div>`).join(""):'<p class="empty-state">Записей пока нет.</p>';
}
$("sendReply").addEventListener("click",async()=>{if(!selectedTicket)return;const body=$("replyText").value.trim();if(!body)return notify("Введите текст ответа");try{await request(`/api/tickets/${selectedTicket.id}/messages`,{method:"POST",body:JSON.stringify({body})});$("replyText").value="";await selectTicket(selectedTicket.id);await loadAll();notify("Ответ отправлен");}catch(e){notify(e.message);}});
$("saveStatus").addEventListener("click",async()=>{if(!selectedTicket)return;try{await request(`/api/tickets/${selectedTicket.id}`,{method:"PATCH",body:JSON.stringify({status:$("ticketStatus").value})});await loadAll();await selectTicket(selectedTicket.id);notify("Статус обновлён");}catch(e){notify(e.message);}});
$("staffRefresh").addEventListener("click",()=>loadAll().then(()=>notify("Данные обновлены")).catch(e=>notify(e.message)));
$("ticketSearch").addEventListener("input",renderQueue);$("statusFilter").addEventListener("change",renderQueue);
$("staffLogout").addEventListener("click",()=>{localStorage.removeItem("zentrix_access_token");location.href="/";});
(async()=>{if(!token){location.href="/";return;}try{currentUser=await request("/api/auth/me");if(!["staff","admin"].includes(currentUser.role)){notify("Нет доступа к панели сотрудников");setTimeout(()=>location.href="/",1000);return;}await loadAll();}catch(e){notify(e.message);localStorage.removeItem("zentrix_access_token");setTimeout(()=>location.href="/",800);}})();
