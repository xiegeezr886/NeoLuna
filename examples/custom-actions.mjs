// Explicitly add this file to configuration.scripts to enable these actions.
// Local scripts have the Node process's filesystem/network authority; only load trusted files.
export const actions = {
  custom_ping: async (params) => ({ pong: true, value: params.value ?? null }),
  custom_group_summary: async ({ group_id }, { call }) => {
    const group = await call('get_group_info', { group_id });
    const members = await call('get_group_member_list', { group_id });
    return { group, administrators: members.filter(x => ['owner', 'admin'].includes(x.role)) };
  }
};
