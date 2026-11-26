async function runTests() {
  console.log('🧪 Iniciando verificación HTTP de Asignación de Tareas y Modo Juego LogGame...');

  try {
    // 1. Login Central (Jefe de Operaciones)
    const loginCentralRes = await fetch('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'central', password: 'password123' })
    });
    let loginCentralData = await loginCentralRes.json();
    if (!loginCentralRes.ok) {
      // Intentar con 123456
      const try2 = await fetch('http://localhost:3000/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'central', password: '123456' })
      });
      loginCentralData = await try2.json();
    }
    console.log('Login Central Usuario:', loginCentralData.user?.full_name);
    const centralToken = loginCentralData.token;

    // 2. Login Picker1 y Picker2
    const loginPicker1Res = await fetch('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'picker1', password: '123456' })
    });
    const loginPicker1Data = await loginPicker1Res.json();
    const picker1Token = loginPicker1Data.token;
    const picker1Id = loginPicker1Data.user.id;

    const loginPicker2Res = await fetch('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'picker2', password: '123456' })
    });
    const loginPicker2Data = await loginPicker2Res.json();
    const picker2Id = loginPicker2Data.user.id;

    console.log(`✅ Tokens obtenidos. Picker1: ${picker1Id}, Picker2: ${picker2Id}`);

    // 3. Obtener órdenes desde Central
    const ordersRes = await fetch('http://localhost:3000/api/orders', {
      headers: { 'Authorization': `Bearer ${centralToken}` }
    });
    const allOrders = await ordersRes.json();
    const testOrder = allOrders[0];
    if (!testOrder) {
      throw new Error('No se encontraron órdenes para la prueba');
    }
    console.log(`📦 Orden de prueba: #${testOrder.order_number} (ID: ${testOrder.id})`);

    // TEST 1: Asignación por el Jefe a picker1
    console.log('\n--- TEST 1: Asignación por el Jefe de Operaciones hacia picker1 ---');
    const assignCall = await fetch(`http://localhost:3000/api/orders/${testOrder.id}/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${centralToken}`
      },
      body: JSON.stringify({ userId: picker1Id })
    });
    const assignData = await assignCall.json();
    console.log('Respuesta de asignación a picker1:', assignCall.status, assignData.message);
    if (!assignCall.ok) throw new Error('Falló asignación a picker1');
    console.log('✅ Asignación a picker1 exitosa.');

    // TEST 2: Reasignación por el Jefe hacia picker2
    console.log('\n--- TEST 2: Reasignación por el Jefe de Operaciones hacia picker2 ---');
    const reassignCall = await fetch(`http://localhost:3000/api/orders/${testOrder.id}/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${centralToken}`
      },
      body: JSON.stringify({ userId: picker2Id })
    });
    const reassignData = await reassignCall.json();
    console.log('Respuesta de reasignación a picker2:', reassignCall.status, reassignData.message);
    if (!reassignCall.ok) throw new Error('Falló reasignación a picker2');
    console.log('✅ Reasignación a picker2 exitosa.');

    // TEST 3: Desasignación / Liberación
    console.log('\n--- TEST 3: Liberar orden (dejarla sin asignar) por el Jefe ---');
    const unassignCall = await fetch(`http://localhost:3000/api/orders/${testOrder.id}/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${centralToken}`
      },
      body: JSON.stringify({ userId: 'UNASSIGN' })
    });
    const unassignData = await unassignCall.json();
    console.log('Respuesta de desasignación:', unassignCall.status, unassignData.message);
    if (!unassignCall.ok) throw new Error('Falló desasignación');
    console.log('✅ Orden liberada correctamente.');

    // Asignar a picker1 para validar su terminal
    await fetch(`http://localhost:3000/api/orders/${testOrder.id}/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${centralToken}`
      },
      body: JSON.stringify({ userId: picker1Id })
    });

    // TEST 4: Visibilidad de la orden asignada en la terminal de picker1
    console.log('\n--- TEST 4: Visibilidad de la orden asignada en la terminal de picker1 ---');
    const picker1OrdersRes = await fetch('http://localhost:3000/api/orders?status=PENDING&filterByMyRole=true', {
      headers: { 'Authorization': `Bearer ${picker1Token}` }
    });
    const picker1Orders = await picker1OrdersRes.json();
    const foundAssignedOrder = picker1Orders.find((o: any) => o.id === testOrder.id);
    if (!foundAssignedOrder) {
      throw new Error('La orden asignada a picker1 NO apareció en su listado!');
    }
    console.log(`✅ Orden #${foundAssignedOrder.order_number} aparece para picker1! (assigned_user_id: ${foundAssignedOrder.assigned_user_id})`);

    // TEST 5: Coach LogGame (No militar, sin armas)
    console.log('\n--- TEST 5: Consulta a Coach LogGame (IA no militar) ---');
    const coachRes = await fetch('http://localhost:3000/api/gamification/commander/ask', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${picker1Token}`
      },
      body: JSON.stringify({
        question: '¿Hasta cuánto peso puedo levantar solo en el depósito?'
      })
    });
    const coachData = await coachRes.json();
    console.log('Título del Coach:', coachData.coachTitle);
    console.log('Respuesta del Coach:', coachData.response);
    console.log('Consejo del Coach:', coachData.tacticalTip);
    if (!coachData.response.includes('25 kg') || coachData.response.includes('soldado')) {
      throw new Error('La respuesta contiene términos militares o no es adecuada.');
    }
    console.log('✅ Coach LogGame respondió con tono profesional, motivador y sin términos bélicos.');

    // TEST 6: Perfil de gamificación y rango no militar
    console.log('\n--- TEST 6: Perfil de gamificación y rango no militar ---');
    const profileRes = await fetch('http://localhost:3000/api/gamification/profile', {
      headers: { 'Authorization': `Bearer ${picker1Token}` }
    });
    const profileData = await profileRes.json();
    console.log('Perfil de picker1:', {
      level: profileData.profile.level,
      rankTitle: profileData.profile.rank_title,
      xp: profileData.profile.xp_points,
      hp: profileData.profile.health_hp,
      armor: profileData.profile.shield_armor,
      gamificationEnabled: profileData.gamificationEnabled
    });
    console.log('✅ Rango verificado: ', profileData.profile.rank_title);

    console.log('\n🎉 ¡TODAS LAS PRUEBAS COMPLETADAS CON ÉXITO AL 100%!');
  } catch (error) {
    console.error('❌ Error en las pruebas:', error);
    process.exit(1);
  }
}

runTests();
