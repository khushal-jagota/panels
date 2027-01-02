<script lang="ts">
 import { groupVisitId } from "../../lib/groupsLeft";
 import ManagerChildren from '../ManagerChildren.svelte';
 import type {ManagerPrincipal} from '../../lib/types';
 let {principal}: {principal:ManagerPrincipal}=$props();
</script>
<section class="page-tickets" aria-label="Tasks">{#key `${principal.kind}:${principal.id}:${$groupVisitId}`}<ManagerChildren {principal}/>{/key}</section>
<style>
.page-tickets{margin-top:0}</style>
